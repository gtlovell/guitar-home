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
import { getNamRigAudioEngine } from "./nam-rig-engine";

export interface AudioInputDeviceOption {
  deviceId: string;
  label: string;
  groupId: string;
  hasLabel: boolean;
  isExternalInterface: boolean;
}

export type AudioDevicePermissionState =
  | "granted"
  | "prompt"
  | "denied"
  | "unknown"
  | "unavailable";

export interface AudioDeviceScanResult {
  devices: AudioInputDeviceOption[];
  permissionState: AudioDevicePermissionState;
  labelsHidden: boolean;
  error: string | null;
}

const EXTERNAL_INTERFACE_PATTERN =
  /\b(focusrite|scarlett|clarett|saffire|usb\s*audio|audio\s*interface|volt\s*\d|ssl\s*\d|motu|apollo|universal\s*audio|uad|presonus|audiobox|steinberg|ur\d+|behringer|umc\d+|audient|id\d+|evo\s*\d|komplete|roland|boss|line\s*6|helix|pod\s*go|kemper|fractal|axe-?fx|quad\s*cortex|neural\s*dsp|irig|apogee|rme|babyface|fireface|m-?audio|tascam|zoom|mackie|solid\s*state|guitar\s*link|dry\s*di)\b/i;

const BUILTIN_MIC_PATTERN =
  /\b(macbook|built-?in|internal\s*mic|iphone|ipad|continuity|airpods|bluetooth|teams|zoomaudio|blackhole|virtual)\b/i;

export function isExternalAudioInterfaceLabel(label: string): boolean {
  const trimmed = label.trim();
  if (!trimmed) return false;
  if (EXTERNAL_INTERFACE_PATTERN.test(trimmed)) return true;
  if (BUILTIN_MIC_PATTERN.test(trimmed)) return false;
  return /\busb\b/i.test(trimmed);
}

export function choosePreferredAudioInputDevice(
  devices: readonly AudioInputDeviceOption[],
  options?: {
    currentDeviceId?: string;
    savedProfileName?: string | null;
    preferExternalOnFreshScan?: boolean;
  },
): AudioInputDeviceOption | null {
  if (devices.length === 0) return null;

  const currentId = options?.currentDeviceId ?? "";
  const preferExternal = Boolean(options?.preferExternalOnFreshScan);
  const currentMatch =
    currentId !== ""
      ? devices.find((d) => d.deviceId === currentId) ?? null
      : null;

  // Keep user's explicit non-default hardware selection when it is still connected
  if (
    currentMatch &&
    currentMatch.deviceId !== "" &&
    currentMatch.deviceId !== "default" &&
    currentMatch.hasLabel
  ) {
    return currentMatch;
  }

  // Match saved DeviceProfile name (ignoring generic placeholders and built-in/default aliases
  // when an external USB audio interface is connected)
  const savedName = options?.savedProfileName?.trim() ?? "";
  const isGenericProfileName =
    !savedName ||
    savedName === "USB Audio Interface (Dry DI)" ||
    /^Audio Input \d+$/i.test(savedName) ||
    /^Default\s*-/i.test(savedName);
  if (!isGenericProfileName) {
    const needle = savedName.toLowerCase();
    const exactOrSub = devices.find(
      (d) =>
        d.hasLabel &&
        d.deviceId !== "default" &&
        (d.label.toLowerCase().includes(needle) ||
          needle.includes(d.label.toLowerCase())),
    );
    if (exactOrSub) return exactOrSub;
  }

  // Prefer external USB audio interfaces (e.g. Focusrite Scarlett Solo) over built-in mics
  if (preferExternal || !currentMatch || currentId === "" || currentId === "default") {
    const dedicatedExternal = devices.find(
      (d) =>
        d.isExternalInterface &&
        d.deviceId !== "" &&
        d.deviceId !== "default" &&
        d.deviceId !== "communications",
    );
    if (dedicatedExternal) return dedicatedExternal;

    const anyExternal = devices.find((d) => d.isExternalInterface);
    if (anyExternal) return anyExternal;
  }

  if (currentMatch) return currentMatch;
  return devices[0] ?? null;
}

function formatGetUserMediaError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Microphone access was denied. Allow microphone permission for this site in your browser (and in macOS System Settings → Privacy & Security → Microphone), then click Scan Interfaces.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No audio input devices were detected by the browser. Check that your USB interface (e.g. Focusrite Scarlett Solo) is powered on and visible in macOS Audio MIDI Setup / System Sound settings.";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "Your audio interface could not be opened because another app or system driver is locking it. Close other DAWs/audio apps or reconnect the USB cable and click Scan Interfaces.";
  }
  if (name === "OverconstrainedError") {
    return "The selected audio interface could not be opened with the requested constraints. Click Scan Interfaces to refresh available devices.";
  }
  return err instanceof Error
    ? err.message
    : "Could not access browser audio input devices.";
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
  private monitorSourceBus: GainNode | null = null;
  private monitorGainNode: GainNode | null = null;
  private captureWorkletNode: AudioWorkletNode | null = null;
  private silentSinkGain: GainNode | null = null;
  private workletRegisteredContexts = new WeakSet<AudioContext>();
  private namRigUnsub: (() => void) | null = null;
  private routedNamOutputNode: AudioNode | null = null;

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

  public subscribeDeviceChange(listener: () => void): () => void {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices
    ) {
      return () => undefined;
    }

    const mediaDevices = navigator.mediaDevices;
    if (typeof mediaDevices.addEventListener === "function") {
      mediaDevices.addEventListener("devicechange", listener);
      return () => {
        mediaDevices.removeEventListener("devicechange", listener);
      };
    }

    const prevHandler = mediaDevices.ondevicechange;
    mediaDevices.ondevicechange = listener;
    return () => {
      if (mediaDevices.ondevicechange === listener) {
        mediaDevices.ondevicechange = prevHandler ?? null;
      }
    };
  }

  private async queryMicrophonePermission(): Promise<AudioDevicePermissionState> {
    if (
      typeof navigator === "undefined" ||
      !navigator.permissions ||
      typeof navigator.permissions.query !== "function"
    ) {
      return "unknown";
    }
    try {
      const status = await navigator.permissions.query({
        name: "microphone" as PermissionName,
      });
      if (
        status.state === "granted" ||
        status.state === "prompt" ||
        status.state === "denied"
      ) {
        return status.state;
      }
      return "unknown";
    } catch {
      return "unknown";
    }
  }

  private async readAudioInputDevices(): Promise<AudioInputDeviceOption[]> {
    const rawDevices = await navigator.mediaDevices.enumerateDevices();
    const seenIds = new Set<string>();
    const result: AudioInputDeviceOption[] = [];

    for (const d of rawDevices) {
      if (d.kind !== "audioinput") continue;
      if (d.deviceId && seenIds.has(d.deviceId)) continue;
      if (d.deviceId) seenIds.add(d.deviceId);

      const trimmedLabel = d.label.trim();
      const hasLabel = trimmedLabel.length > 0;
      result.push({
        deviceId: d.deviceId,
        label: hasLabel ? trimmedLabel : `Audio Input ${result.length + 1}`,
        groupId: d.groupId,
        hasLabel,
        isExternalInterface: hasLabel
          ? isExternalAudioInterfaceLabel(trimmedLabel)
          : false,
      });
    }

    return result;
  }

  public async scanInputDevices(
    requestPermission = false,
  ): Promise<AudioDeviceScanResult> {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== "function"
    ) {
      const insecure =
        typeof window !== "undefined" && window.isSecureContext === false;
      return {
        devices: [],
        permissionState: "unavailable",
        labelsHidden: true,
        error: insecure
          ? "Audio interface detection requires a secure origin (https:// or http://localhost)."
          : "Browser audio device enumeration (navigator.mediaDevices) is unavailable.",
      };
    }

    let permissionState = await this.queryMicrophonePermission();
    let error: string | null = null;
    let devices = await this.readAudioInputDevices();
    let labelsHidden =
      devices.length === 0 || devices.every((d) => !d.hasLabel || !d.deviceId);

    // Request permission explicitly when asked, or re-open briefly if permission is already granted
    // but Safari/WebKit hid device labels until an active MediaStream is opened.
    const shouldProbeStream =
      typeof navigator.mediaDevices.getUserMedia === "function" &&
      (requestPermission || (permissionState === "granted" && labelsHidden));

    if (shouldProbeStream) {
      let tempStream: MediaStream | null = null;
      try {
        // Use minimal { audio: true } for the permission/enumeration probe so browsers never reject
        // hardware-specific constraints on the default device before listing USB interfaces.
        tempStream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        permissionState = "granted";
        // Enumerate WHILE tempStream is still open so macOS Safari/WebKit and Chromium expose
        // every connected USB interface (e.g. Focusrite Scarlett Solo) with full device labels.
        devices = await this.readAudioInputDevices();
      } catch (err) {
        const errName =
          err instanceof DOMException
            ? err.name
            : err instanceof Error
              ? err.name
              : "";
        if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
          permissionState = "denied";
        }
        if (requestPermission) {
          error = formatGetUserMediaError(err);
        }
        devices = await this.readAudioInputDevices();
      } finally {
        if (tempStream) {
          for (const track of tempStream.getTracks()) track.stop();
        }
      }
      labelsHidden =
        devices.length === 0 || devices.every((d) => !d.hasLabel || !d.deviceId);
    }

    if (!labelsHidden && permissionState === "unknown") {
      permissionState = "granted";
    }

    return {
      devices,
      permissionState,
      labelsHidden,
      error,
    };
  }

  public async enumerateInputDevices(
    requestPermission = false,
  ): Promise<AudioInputDeviceOption[]> {
    const result = await this.scanInputDevices(requestPermission);
    return result.devices;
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

    const baseConstraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: Math.max(2, channel + 1) },
    };

    let stream: MediaStream;
    if (options.deviceId && options.deviceId !== "default") {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...baseConstraints,
            deviceId: { exact: options.deviceId },
          },
          video: false,
        });
      } catch (err) {
        const errName =
          err instanceof DOMException
            ? err.name
            : err instanceof Error
              ? err.name
              : "";
        if (errName === "OverconstrainedError" || errName === "NotFoundError") {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              ...baseConstraints,
              deviceId: { ideal: options.deviceId },
            },
            video: false,
          });
        } else {
          throw new Error(formatGetUserMediaError(err));
        }
      }
    } else {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: baseConstraints,
          video: false,
        });
      } catch (err) {
        throw new Error(formatGetUserMediaError(err));
      }
    }
    this.stream = stream;

    const source = ctx.createMediaStreamSource(stream);
    const trackSettings = stream.getAudioTracks()[0]?.getSettings?.();
    const detectedChannels = Math.max(
      1,
      Math.min(8, trackSettings?.channelCount || source.channelCount || 2),
    );
    const splitter = ctx.createChannelSplitter(Math.max(4, detectedChannels));
    const safeChannel = Math.min(channel, detectedChannels - 1);

    const inputGain = ctx.createGain();
    inputGain.gain.value = this.inputGainLinear;

    // Monitor branch sits strictly AFTER the dry-DI detection split on `inputGain`,
    // so optional NAM amp/cab distortion can never reach the pitch/onset worklet or WAV recorder.
    const monitorSourceBus = ctx.createGain();
    monitorSourceBus.gain.value = 1;

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = this.directMonitorEnabled ? 1 : 0;

    source.connect(splitter);
    splitter.connect(inputGain, safeChannel, 0);
    inputGain.connect(monitorSourceBus);
    monitorGain.connect(ctx.destination);

    this.sourceNode = source;
    this.splitterNode = splitter;
    this.inputGainNode = inputGain;
    this.monitorSourceBus = monitorSourceBus;
    this.monitorGainNode = monitorGain;

    await this.attachCaptureWorklet(ctx, inputGain);
    this.syncMonitorRoutingWithNamRig();

    // Re-route live monitoring automatically if the user toggles the optional NAM Rig or Bypass
    this.namRigUnsub?.();
    this.namRigUnsub = getNamRigAudioEngine().subscribe(() => {
      this.syncMonitorRoutingWithNamRig();
    });

    return this.getActiveTrackSettings();
  }

  /**
   * Routes the live monitor path either directly (`monitorSourceBus -> monitorGainNode`)
   * or through the optional lazy-loaded NAM Amp & Cab IR chain, while keeping the
   * pre-amp dry DI detection tap (`inputGainNode -> captureWorkletNode`) completely untouched.
   */
  public syncMonitorRoutingWithNamRig(): void {
    if (!this.monitorSourceBus || !this.monitorGainNode) return;
    try {
      this.monitorSourceBus.disconnect();
    } catch {
      // Ignore
    }
    if (this.routedNamOutputNode) {
      try {
        this.routedNamOutputNode.disconnect(this.monitorGainNode);
      } catch {
        // Ignore
      }
      this.routedNamOutputNode = null;
    }

    const namNodes = getNamRigAudioEngine().getDiMonitorNodes();
    if (namNodes) {
      this.monitorSourceBus.connect(namNodes.inputNode);
      namNodes.outputNode.connect(this.monitorGainNode);
      this.routedNamOutputNode = namNodes.outputNode;
    } else {
      this.monitorSourceBus.connect(this.monitorGainNode);
    }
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
    this.namRigUnsub?.();
    this.namRigUnsub = null;
    if (this.routedNamOutputNode && this.monitorGainNode) {
      try {
        this.routedNamOutputNode.disconnect(this.monitorGainNode);
      } catch {
        // Ignore
      }
    }
    this.routedNamOutputNode = null;
    try {
      this.silentSinkGain?.disconnect();
      this.monitorSourceBus?.disconnect();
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
    this.monitorSourceBus = null;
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
