"use client";

import {
  alignRecordingToBacking,
  detectClickLatencyOffsetMs,
  encodeMonoWavPcm16,
  generateCalibrationClickTrain,
  splitRoundTripLatency,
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

const DI_WORKLET_PROCESSOR_NAME = "guitar-home-di-capture";

const DI_WORKLET_SOURCE = `
class GuitarHomeDiCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._recording = false;
    this._meterCounter = 0;
    this._peakAcc = 0;
    this._sumSqAcc = 0;
    this._sampleCount = 0;
    this._clipping = false;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (msg && msg.type === "set-recording") {
        this._recording = Boolean(msg.recording);
      }
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];

    for (let i = 0; i < ch.length; i += 1) {
      const s = ch[i];
      const abs = Math.abs(s);
      if (abs > this._peakAcc) this._peakAcc = abs;
      if (abs >= 0.985) this._clipping = true;
      this._sumSqAcc += s * s;
      this._sampleCount += 1;
    }

    if (this._recording) {
      const copy = new Float32Array(ch.length);
      copy.set(ch);
      this.port.postMessage({ type: "pcm", samples: copy }, [copy.buffer]);
    }

    this._meterCounter += 1;
    // Post meter update roughly every ~32ms (12 render quanta @ 48kHz)
    if (this._meterCounter >= 12) {
      const rms = Math.sqrt(this._sumSqAcc / Math.max(1, this._sampleCount));
      this.port.postMessage({
        type: "meter",
        rms,
        peak: this._peakAcc,
        clipping: this._clipping,
      });
      this._meterCounter = 0;
      this._peakAcc = 0;
      this._sumSqAcc = 0;
      this._sampleCount = 0;
      this._clipping = false;
    }

    return true;
  }
}
registerProcessor("${DI_WORKLET_PROCESSOR_NAME}", GuitarHomeDiCaptureProcessor);
`;

function linearToDb(linear: number): number {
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
 * optional direct monitoring, synchronized WAV take recording, and loopback latency calibration.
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
  private meterListeners = new Set<(reading: DiMeterReading) => void>();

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

  public subscribeMeter(listener: (reading: DiMeterReading) => void): () => void {
    this.meterListeners.add(listener);
    return () => {
      this.meterListeners.delete(listener);
    };
  }

  private emitMeter(reading: DiMeterReading): void {
    for (const listener of this.meterListeners) {
      listener(reading);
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

    if (requestPermission && typeof navigator.mediaDevices.getUserMedia === "function") {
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
  }): Promise<DiTrackConstraintStatus> {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      throw new Error("Browser audio input capture (getUserMedia) is unavailable");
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
      const blob = new Blob([DI_WORKLET_SOURCE], { type: "text/javascript" });
      const url = URL.createObjectURL(blob);
      try {
        await ctx.audioWorklet.addModule(url);
        this.workletRegisteredContexts.add(ctx);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    const worklet = new AudioWorkletNode(ctx, DI_WORKLET_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
    });

    worklet.port.onmessage = (event: MessageEvent) => {
      const data = event.data as
        | { type: "meter"; rms: number; peak: number; clipping: boolean }
        | { type: "pcm"; samples: Float32Array };
      if (!data) return;
      if (data.type === "meter") {
        this.emitMeter({
          rmsDb: Number(linearToDb(data.rms).toFixed(1)),
          peakDb: Number(linearToDb(data.peak).toFixed(1)),
          clipping: data.clipping,
        });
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
   * Runs the guided loopback / click-detection latency calibration routine.
   * - "hardware": emits a high-SNR chirp click train to AudioContext.destination while
   *   recording dry-DI input, then measures round-trip offset via matched-filter cross-correlation.
   * - "simulated": runs the exact same DSP probe and detector against a deterministic browser-latency
   *   loopback model so the calibration workflow can be verified even without a physical patch cable.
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

      // Mute direct monitoring during loopback test to prevent feedback loops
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
      // Deterministic loopback verification pass using browser-reported latency + realistic interface overhead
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
