"use client";

import {
  DEFAULT_NOISE_GATE_DB,
  RealtimeDiDetector,
  alignRecordingToBacking,
  detectClickLatencyOffsetMs,
  encodeMonoWavPcm16,
  generateCalibrationClickTrain,
  linearToDbfs,
  splitRoundTripLatency,
  synthesizeGuitarDiClip,
  type DetectionTelemetryFrame,
  type LatencyCalibrationMeasurement,
  type SplitLatencyProfile,
} from "@/core";
import {
  ensureStudioAudioContextRunning,
  getBrowserAudioDiagnostics,
  getStudioAudioContext,
} from "./audio-context";

export interface AudioInputDeviceOption {
  deviceId: string;
  label: string;
  groupId: string;
}

export interface DiMeterReading {
  rmsDb: number;
  peakDb: number;
  clipping: boolean;
}

export interface DiTrackConstraintStatus {
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  channelCount: number | null;
  sampleRate: number | null;
}

export interface RecordedTakeResult {
  wavBytes: Uint8Array;
  alignedSamples: Float32Array;
  sampleRate: number;
  durationSeconds: number;
  startOffsetSeconds: number;
  calibratedLatencyMs: number;
}

export interface CalibrationWizardResult {
  mode: "hardware" | "simulated";
  measurement: LatencyCalibrationMeasurement;
  split: SplitLatencyProfile;
  browserBaseLatencyMs: number;
  browserOutputLatencyMs: number;
}

export interface NoiseGateCalibrationResult {
  mode: "hardware" | "simulated";
  measuredFloorDb: number;
  peakFloorDb: number;
  recommendedGateDb: number;
  sampleCount: number;
}

const DI_DETECTION_WORKLET_URL = "/worklets/di-detection-processor.js";
const DI_DETECTION_PROCESSOR_NAME = "guitar-home-di-detection";

function linearToMeterDb(linear: number): number {
  if (linear <= 1e-5) return -60;
  return Math.max(-60, Math.min(0, 20 * Math.log10(linear)));
}

function concatFloat32Arrays(chunks: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const result = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

/**
 * Manages USB audio interface dry-DI enumeration, raw unprocessed capture
 * (echoCancellation/noiseSuppression/autoGainControl all disabled),
 * mono channel selection (Ch 1-4), live metering + clipping detection,
 * real-time MPM pitch & spectral-flux onset detection AudioWorklet,
 * noise-gate calibration, optional direct monitoring, synchronized WAV take
 * recording, and loopback latency calibration.
 */
export class DryDiInputManager {
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private splitterNode: ChannelSplitterNode | null = null;
  private inputGainNode: GainNode | null = null;
  private monitorGainNode: GainNode | null = null;
  private captureWorkletNode: AudioWorkletNode | null = null;
  private silentSinkGain: GainNode | null = null;
  private workletRegisteredContexts = new WeakSet<AudioContext>();

  private activeDeviceId = "";
  private activeChannel = 0; // 0-indexed (UI shows 1..4)
  private inputGainLinear = 1.0;
  private directMonitorEnabled = false;
  private noiseGateDb = DEFAULT_NOISE_GATE_DB;
  private latencyCompensationMs = 0;

  private meterListeners = new Set<(reading: DiMeterReading) => void>();
  private telemetryListeners = new Set<(frame: DetectionTelemetryFrame) => void>();
  private lastTelemetry: DetectionTelemetryFrame | null = null;

  private isRecording = false;
  private recordedChunks: Float32Array[] = [];
  private recordStartTimelineSeconds = 0;

  public isArmed(): boolean {
    return this.stream !== null && this.stream.active;
  }

  public getActiveChannel(): number {
    return this.activeChannel;
  }

  public getActiveDeviceId(): string {
    return this.activeDeviceId;
  }

  public getNoiseGateDb(): number {
    return this.noiseGateDb;
  }

  public setNoiseGateDb(db: number): void {
    if (!Number.isFinite(db)) return;
    this.noiseGateDb = Math.max(-75, Math.min(-18, Number(db.toFixed(1))));
    this.captureWorkletNode?.port.postMessage({
      type: "set-noise-gate",
      noiseGateDb: this.noiseGateDb,
    });
  }

  public getLatencyCompensationMs(): number {
    return this.latencyCompensationMs;
  }

  public setLatencyCompensationMs(ms: number): void {
    if (!Number.isFinite(ms)) return;
    this.latencyCompensationMs = Math.max(0, ms);
    this.captureWorkletNode?.port.postMessage({
      type: "set-latency-ms",
      latencyMs: this.latencyCompensationMs,
    });
  }

  public getLastTelemetry(): DetectionTelemetryFrame | null {
    return this.lastTelemetry;
  }

  public subscribeMeter(listener: (reading: DiMeterReading) => void): () => void {
    this.meterListeners.add(listener);
    return () => {
      this.meterListeners.delete(listener);
    };
  }

  public subscribeTelemetry(
    listener: (frame: DetectionTelemetryFrame) => void,
  ): () => void {
    this.telemetryListeners.add(listener);
    return () => {
      this.telemetryListeners.delete(listener);
    };
  }

  private emitMeter(reading: DiMeterReading): void {
    for (const listener of this.meterListeners) {
      listener(reading);
    }
  }

  private emitTelemetry(frame: DetectionTelemetryFrame): void {
    this.lastTelemetry = frame;
    for (const listener of this.telemetryListeners) {
      listener(frame);
    }
  }

  public async enumerateInputDevices(
    requestPermission = false,
  ): Promise<AudioInputDeviceOption[]> {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== "function"
    ) {
      return [];
    }

    if (
      requestPermission &&
      typeof navigator.mediaDevices.getUserMedia === "function"
    ) {
      try {
        const tempStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        for (const track of tempStream.getTracks()) track.stop();
      } catch {
        // Permission denied or no audio input hardware; still return whatever enumerateDevices exposes
      }
    }

    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === "audioinput")
      .map((d, index) => ({
        deviceId: d.deviceId,
        label: d.label || `Audio Input ${index + 1}`,
        groupId: d.groupId,
      }));
  }

  public async armInput(options: {
    deviceId?: string;
    channel?: number;
    gain?: number;
    directMonitor?: boolean;
    noiseGateDb?: number;
    latencyCompensationMs?: number;
  }): Promise<DiTrackConstraintStatus> {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      throw new Error(
        "Browser audio input capture (getUserMedia) is unavailable",
      );
    }

    this.disarmInput();

    const ctx = await ensureStudioAudioContextRunning();
    if (!ctx) {
      throw new Error("Web Audio API is unavailable");
    }

    const channel = Math.max(0, Math.min(3, Math.floor(options.channel ?? 0)));
    this.activeChannel = channel;
    this.activeDeviceId = options.deviceId ?? "";
    this.inputGainLinear = Math.max(0, Math.min(4, options.gain ?? 1));
    this.directMonitorEnabled = Boolean(options.directMonitor);
    if (options.noiseGateDb !== undefined) {
      this.noiseGateDb = Math.max(-75, Math.min(-18, options.noiseGateDb));
    }
    if (options.latencyCompensationMs !== undefined) {
      this.latencyCompensationMs = Math.max(0, options.latencyCompensationMs);
    }

    const constraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: Math.max(2, channel + 1) },
    };
    if (options.deviceId && options.deviceId !== "default") {
      constraints.deviceId = { ideal: options.deviceId };
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: constraints,
      video: false,
    });
    this.stream = stream;

    const source = ctx.createMediaStreamSource(stream);
    const detectedChannels = Math.max(
      1,
      Math.min(8, source.channelCount || 2),
    );
    const splitter = ctx.createChannelSplitter(Math.max(4, detectedChannels));
    const safeChannel = Math.min(channel, detectedChannels - 1);

    const inputGain = ctx.createGain();
    inputGain.gain.value = this.inputGainLinear;

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = this.directMonitorEnabled ? 1 : 0;

    source.connect(splitter);
    splitter.connect(inputGain, safeChannel, 0);
    inputGain.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    this.sourceNode = source;
    this.splitterNode = splitter;
    this.inputGainNode = inputGain;
    this.monitorGainNode = monitorGain;

    await this.attachCaptureWorklet(ctx, inputGain);

    return this.getActiveTrackSettings();
  }

  private async attachCaptureWorklet(
    ctx: AudioContext,
    inputNode: AudioNode,
  ): Promise<void> {
    if (typeof AudioWorkletNode === "undefined" || !ctx.audioWorklet) {
      return;
    }

    if (!this.workletRegisteredContexts.has(ctx)) {
      await ctx.audioWorklet.addModule(DI_DETECTION_WORKLET_URL);
      this.workletRegisteredContexts.add(ctx);
    }

    const worklet = new AudioWorkletNode(ctx, DI_DETECTION_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: {
        noiseGateDb: this.noiseGateDb,
        latencyCompensationMs: this.latencyCompensationMs,
      },
    });

    worklet.port.onmessage = (event: MessageEvent) => {
      const data = event.data as
        | { type: "meter"; rms: number; peak: number; clipping: boolean }
        | { type: "pcm"; samples: Float32Array }
        | { type: "telemetry"; frame: DetectionTelemetryFrame };
      if (!data) return;
      if (data.type === "meter") {
        this.emitMeter({
          rmsDb: Number(linearToMeterDb(data.rms).toFixed(1)),
          peakDb: Number(linearToMeterDb(data.peak).toFixed(1)),
          clipping: data.clipping,
        });
      } else if (data.type === "telemetry") {
        this.emitTelemetry(data.frame);
      } else if (data.type === "pcm" && this.isRecording) {
        this.recordedChunks.push(data.samples);
      }
    };

    // Keep processor alive with a silent zero-gain sink connected to destination
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;

    inputNode.connect(worklet);
    worklet.connect(silentSink);
    silentSink.connect(ctx.destination);

    this.captureWorkletNode = worklet;
    this.silentSinkGain = silentSink;
  }

  public setChannel(channelIndex: number): void {
    const clamped = Math.max(0, Math.min(3, Math.floor(channelIndex)));
    this.activeChannel = clamped;
    if (this.splitterNode && this.inputGainNode && this.sourceNode) {
      const maxChan = Math.max(1, this.sourceNode.channelCount || 2);
      const safeChannel = Math.min(clamped, maxChan - 1);
      try {
        this.splitterNode.disconnect();
      } catch {
        // Ignore
      }
      this.splitterNode.connect(this.inputGainNode, safeChannel, 0);
    }
  }

  public setInputGain(gainLinear: number): void {
    this.inputGainLinear = Math.max(0, Math.min(4, gainLinear));
    if (this.inputGainNode) {
      const ctx = getStudioAudioContext();
      if (ctx) {
        this.inputGainNode.gain.setTargetAtTime(
          this.inputGainLinear,
          ctx.currentTime,
          0.01,
        );
      } else {
        this.inputGainNode.gain.value = this.inputGainLinear;
      }
    }
  }

  public setDirectMonitoring(enabled: boolean): void {
    this.directMonitorEnabled = enabled;
    if (this.monitorGainNode) {
      const ctx = getStudioAudioContext();
      if (ctx) {
        this.monitorGainNode.gain.setTargetAtTime(
          enabled ? 1 : 0,
          ctx.currentTime,
          0.008,
        );
      } else {
        this.monitorGainNode.gain.value = enabled ? 1 : 0;
      }
    }
  }

  public getActiveTrackSettings(): DiTrackConstraintStatus {
    const track = this.stream?.getAudioTracks()[0];
    if (!track || typeof track.getSettings !== "function") {
      return {
        echoCancellation: null,
        noiseSuppression: null,
        autoGainControl: null,
        channelCount: null,
        sampleRate: null,
      };
    }
    const settings = track.getSettings();
    return {
      echoCancellation:
        typeof settings.echoCancellation === "boolean"
          ? settings.echoCancellation
          : null,
      noiseSuppression:
        typeof settings.noiseSuppression === "boolean"
          ? settings.noiseSuppression
          : null,
      autoGainControl:
        typeof settings.autoGainControl === "boolean"
          ? settings.autoGainControl
          : null,
      channelCount:
        typeof settings.channelCount === "number" ? settings.channelCount : null,
      sampleRate:
        typeof settings.sampleRate === "number" ? settings.sampleRate : null,
    };
  }

  public startTakeRecording(startTimelineSeconds: number): void {
    if (!this.isArmed() || !this.captureWorkletNode) {
      throw new Error(
        "Arm a dry-DI input device in Audio & Settings (or click Arm DI) before recording.",
      );
    }
    this.recordedChunks = [];
    this.recordStartTimelineSeconds = Math.max(0, startTimelineSeconds);
    this.isRecording = true;
    this.captureWorkletNode.port.postMessage({
      type: "set-recording",
      recording: true,
    });
  }

  public stopTakeRecording(totalLatencyMs: number): RecordedTakeResult {
    const ctx = getStudioAudioContext();
    const sampleRate = ctx?.sampleRate ?? 48000;

    this.isRecording = false;
    this.captureWorkletNode?.port.postMessage({
      type: "set-recording",
      recording: false,
    });

    const rawSamples = concatFloat32Arrays(this.recordedChunks);
    this.recordedChunks = [];

    const alignedSamples = alignRecordingToBacking(
      rawSamples,
      sampleRate,
      Math.max(0, totalLatencyMs),
    );
    const finalSamples = alignedSamples.length > 0 ? alignedSamples : rawSamples;
    const wavBytes = encodeMonoWavPcm16(finalSamples, sampleRate);

    return {
      wavBytes,
      alignedSamples: finalSamples,
      sampleRate,
      durationSeconds: finalSamples.length / sampleRate,
      startOffsetSeconds: this.recordStartTimelineSeconds,
      calibratedLatencyMs: Math.max(0, totalLatencyMs),
    };
  }

  /**
   * Measures ambient room hum / pickup buzz over a short quiet window and computes
   * a recommended noise-gate threshold (+6 dB headroom above the 90th-percentile floor).
   */
  public async calibrateNoiseFloor(options: {
    mode: "hardware" | "simulated";
    durationMs?: number;
  }): Promise<NoiseGateCalibrationResult> {
    const durationMs = options.durationMs ?? 1200;

    if (options.mode === "hardware") {
      if (!this.isArmed()) {
        throw new Error(
          "Arm your USB audio interface input first before measuring ambient noise floor.",
        );
      }

      const readings: number[] = [];
      const peaks: number[] = [];
      const unsub = this.subscribeMeter((r) => {
        readings.push(r.rmsDb);
        peaks.push(r.peakDb);
      });

      await new Promise((resolve) => setTimeout(resolve, durationMs));
      unsub();

      if (readings.length === 0) {
        return {
          mode: "hardware",
          measuredFloorDb: -60,
          peakFloorDb: -56,
          recommendedGateDb: -52,
          sampleCount: 0,
        };
      }

      const sorted = [...readings].sort((a, b) => a - b);
      const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] ?? -60;
      const peakFloorDb = Math.max(...peaks);
      const recommendedGateDb = Math.max(
        -70,
        Math.min(-24, Math.ceil(p90 + 6)),
      );

      return {
        mode: "hardware",
        measuredFloorDb: Number(p90.toFixed(1)),
        peakFloorDb: Number(peakFloorDb.toFixed(1)),
        recommendedGateDb,
        sampleCount: readings.length,
      };
    }

    // Deterministic simulated pickup hum + room noise floor verification (~-58 dBFS)
    const sampleRate = 48000;
    const totalSamples = Math.round(sampleRate * 0.5);
    const frameSize = 1024;
    const frameRmsValues: number[] = [];
    let maxPeak = 0;

    for (let start = 0; start + frameSize <= totalSamples; start += frameSize) {
      let sumSq = 0;
      for (let i = 0; i < frameSize; i += 1) {
        const t = (start + i) / sampleRate;
        // 60 Hz mains hum + 180 Hz odd harmonic + subtle pickup hiss
        const hum =
          0.0014 * Math.sin(2 * Math.PI * 60 * t) +
          0.0005 * Math.sin(2 * Math.PI * 180 * t) +
          0.0003 * Math.sin(2 * Math.PI * 317 * t);
        const abs = Math.abs(hum);
        if (abs > maxPeak) maxPeak = abs;
        sumSq += hum * hum;
      }
      frameRmsValues.push(linearToDbfs(Math.sqrt(sumSq / frameSize)));
    }

    const sorted = [...frameRmsValues].sort((a, b) => a - b);
    const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] ?? -58;
    const peakFloorDb = linearToDbfs(maxPeak);
    const recommendedGateDb = Math.max(
      -70,
      Math.min(-24, Math.ceil(p90 + 6)),
    );

    return {
      mode: "simulated",
      measuredFloorDb: Number(p90.toFixed(1)),
      peakFloorDb: Number(peakFloorDb.toFixed(1)),
      recommendedGateDb,
      sampleCount: frameRmsValues.length,
    };
  }

  /**
   * Feeds a deterministic plucked electric-guitar DI note through the exact same
   * `RealtimeDiDetector` kernel so the Live Tuner & Pick-Attack Indicator can be
   * health-checked interactively without requiring a plugged-in instrument.
   */
  public runSignalHealthTestNote(midi = 57): {
    onsetDetected: boolean;
    sustainedFrame: DetectionTelemetryFrame;
  } {
    const sampleRate = 48000;
    const samples = synthesizeGuitarDiClip(
      { sampleRate, durationSec: 0.45, noiseFloorAmplitude: 0.0004, seed: midi * 97 },
      [{ startSec: 0.06, durationSec: 0.34, midi, gain: 0.5, picked: true }],
    );

    const detector = new RealtimeDiDetector({
      sampleRate,
      noiseGateDb: this.noiseGateDb,
      latencyCompensationMs: this.latencyCompensationMs,
    });

    let onsetFrame: DetectionTelemetryFrame | null = null;
    let sustainedFrame: DetectionTelemetryFrame | null = null;

    for (let i = 0; i < samples.length; i += 128) {
      const block = samples.subarray(i, Math.min(samples.length, i + 128));
      const frames = detector.processBlock(block, i / sampleRate);
      for (const frame of frames) {
        if (frame.isOnset && !onsetFrame) {
          onsetFrame = frame;
        }
        if (
          frame.rawTimestampSec >= 0.16 &&
          frame.rawTimestampSec <= 0.32 &&
          frame.frequencyHz !== null
        ) {
          sustainedFrame = frame;
        }
      }
    }

    const fallbackFrame: DetectionTelemetryFrame = {
      timestampSec: 0.2,
      rawTimestampSec: 0.2,
      frequencyHz: null,
      midiFloat: null,
      nearestMidi: null,
      noteName: null,
      centsDeviation: null,
      confidence: 0,
      rms: 0,
      rmsDb: -60,
      isOnset: false,
      onsetTimeSec: null,
      onsetStrength: 0,
      gated: true,
    };

    const chosenSustained = sustainedFrame ?? onsetFrame ?? fallbackFrame;

    // Emit the onset pulse first, then the stabilized sustained pitch readout
    if (onsetFrame) {
      this.emitTelemetry({
        ...chosenSustained,
        isOnset: true,
        onsetTimeSec: onsetFrame.onsetTimeSec,
        onsetStrength: onsetFrame.onsetStrength,
      });
    } else {
      this.emitTelemetry(chosenSustained);
    }

    this.emitMeter({
      rmsDb: Number(Math.max(-60, chosenSustained.rmsDb).toFixed(1)),
      peakDb: Number(Math.max(-60, chosenSustained.rmsDb + 3).toFixed(1)),
      clipping: false,
    });

    return {
      onsetDetected: onsetFrame !== null,
      sustainedFrame: chosenSustained,
    };
  }

  /**
   * Runs the guided loopback / click-detection latency calibration routine.
   */
  public async runLoopbackCalibration(options: {
    mode: "hardware" | "simulated";
    simulatedRoundTripMs?: number;
  }): Promise<CalibrationWizardResult> {
    const ctx = await ensureStudioAudioContextRunning();
    const diag = getBrowserAudioDiagnostics();
    const sampleRate = ctx?.sampleRate ?? diag.sampleRate ?? 48000;
    const probe = generateCalibrationClickTrain({
      sampleRate,
      clickCount: 6,
      clickIntervalSeconds: 0.3,
      leadInSeconds: 0.15,
      tailSeconds: 0.3,
    });

    let recorded: Float32Array;

    if (options.mode === "hardware") {
      if (!ctx) {
        throw new Error("Web Audio API is unavailable");
      }
      if (!this.isArmed() || !this.captureWorkletNode) {
        throw new Error(
          "Arm your USB audio interface input first before running hardware loopback calibration.",
        );
      }

      const prevMonitor = this.directMonitorEnabled;
      this.setDirectMonitoring(false);

      this.recordedChunks = [];
      this.isRecording = true;
      this.captureWorkletNode.port.postMessage({
        type: "set-recording",
        recording: true,
      });

      const probeBuffer = ctx.createBuffer(1, probe.samples.length, sampleRate);
      probeBuffer.copyToChannel(new Float32Array(probe.samples), 0);

      const source = ctx.createBufferSource();
      source.buffer = probeBuffer;
      source.connect(ctx.destination);
      source.start(ctx.currentTime + 0.04);

      const waitMs = Math.ceil((probe.durationSeconds + 0.18) * 1000);
      await new Promise((resolve) => setTimeout(resolve, waitMs));

      this.isRecording = false;
      this.captureWorkletNode.port.postMessage({
        type: "set-recording",
        recording: false,
      });
      this.setDirectMonitoring(prevMonitor);

      recorded = concatFloat32Arrays(this.recordedChunks);
      this.recordedChunks = [];
    } else {
      const targetMs =
        options.simulatedRoundTripMs ??
        Math.max(8.5, Number((diag.totalBrowserLatencyMs + 5.2).toFixed(2)));
      const delaySamples = Math.round((targetMs * sampleRate) / 1000);
      recorded = new Float32Array(probe.samples.length + delaySamples + 256);
      for (let i = 0; i < probe.samples.length; i += 1) {
        recorded[i + delaySamples] = (probe.samples[i] ?? 0) * 0.8;
      }
    }

    const measurement = detectClickLatencyOffsetMs(recorded, probe, {
      minLatencyMs: 0,
      maxLatencyMs: 250,
    });

    const split = splitRoundTripLatency(
      measurement.roundTripMs,
      diag.baseLatencyMs,
      diag.outputLatencyMs,
    );

    return {
      mode: options.mode,
      measurement,
      split,
      browserBaseLatencyMs: diag.baseLatencyMs,
      browserOutputLatencyMs: diag.outputLatencyMs,
    };
  }

  public disarmInput(): void {
    this.isRecording = false;
    this.recordedChunks = [];
    try {
      this.captureWorkletNode?.port.postMessage({
        type: "set-recording",
        recording: false,
      });
      this.captureWorkletNode?.disconnect();
    } catch {
      // Ignore
    }
    try {
      this.silentSinkGain?.disconnect();
      this.monitorGainNode?.disconnect();
      this.inputGainNode?.disconnect();
      this.splitterNode?.disconnect();
      this.sourceNode?.disconnect();
    } catch {
      // Ignore
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
    }
    this.stream = null;
    this.sourceNode = null;
    this.splitterNode = null;
    this.inputGainNode = null;
    this.monitorGainNode = null;
    this.captureWorkletNode = null;
    this.silentSinkGain = null;
    this.lastTelemetry = null;
    this.emitMeter({ rmsDb: -60, peakDb: -60, clipping: false });
  }
}

let diManagerSingleton: DryDiInputManager | null = null;

export function getDryDiInputManager(): DryDiInputManager {
  if (!diManagerSingleton) {
    diManagerSingleton = new DryDiInputManager();
  }
  return diManagerSingleton;
}
