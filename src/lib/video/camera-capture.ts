"use client";

import {
  DEFAULT_FRETBOARD_QUAD,
  buildFretboardGeometryFromQuad,
  projectStringFretToPoint,
  type VideoCaptureMode,
  type VideoSyncMetadata,
} from "@/core";

export interface VideoInputDeviceOption {
  deviceId: string;
  label: string;
  groupId: string;
}

export interface VideoRecordingStopResult {
  blob: Blob;
  mimeType: string;
  sync: VideoSyncMetadata;
}

const PREFERRED_VIDEO_MIMES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
  "video/mp4",
] as const;

export function pickSupportedVideoMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "video/webm";
  if (typeof MediaRecorder.isTypeSupported !== "function") return "video/webm";
  for (const mime of PREFERRED_VIDEO_MIMES) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Ignore unsupported probe
    }
  }
  return "video/webm";
}

/**
 * Generates a realistic single-camera fretboard-framed animated stream via
 * `<canvas>.captureStream(30)` when a physical webcam is unavailable or when
 * running in Simulated Fretboard Cam mode (e.g., studio demo & headless E2E).
 *
 * Uses the exact same `MediaRecorder` encoding & Web Audio sync pipeline as a
 * physical USB/built-in webcam.
 */
class SimulatedFretboardCameraSource {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private rafId: number | null = null;
  private stream: MediaStream | null = null;
  private startPerfMs = 0;

  public constructor(
    private readonly width = 960,
    private readonly height = 540,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext("2d");
  }

  public start(): MediaStream {
    this.startPerfMs = performance.now();
    this.renderFrame();
    const loop = () => {
      this.renderFrame();
      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);

    const captureFn = (
      this.canvas as HTMLCanvasElement & {
        captureStream?: (fps?: number) => MediaStream;
      }
    ).captureStream;
    if (typeof captureFn !== "function") {
      throw new Error("Canvas captureStream() is not supported in this browser.");
    }
    this.stream = captureFn.call(this.canvas, 30);
    return this.stream;
  }

  public stop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }

  private renderFrame(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.width;
    const h = this.height;
    const elapsedSec = (performance.now() - this.startPerfMs) / 1000;

    // Dark studio backdrop
    ctx.fillStyle = "#121316";
    ctx.fillRect(0, 0, w, h);

    // Subtle desk/body lighting gradient
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, "#1c1f24");
    bgGrad.addColorStop(0.5, "#111216");
    bgGrad.addColorStop(1, "#0b0c0f");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const geom = buildFretboardGeometryFromQuad(DEFAULT_FRETBOARD_QUAD, {
      visibleFretStart: 0,
      visibleFretEnd: 12,
      lowStringAtTop: true,
    });

    const { quad } = geom;
    // Rosewood fretboard surface with crisp bright binding edges for CV edge detection
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(quad.nutTop.x * w, quad.nutTop.y * h);
    ctx.lineTo(quad.bridgeTop.x * w, quad.bridgeTop.y * h);
    ctx.lineTo(quad.bridgeBottom.x * w, quad.bridgeBottom.y * h);
    ctx.lineTo(quad.nutBottom.x * w, quad.nutBottom.y * h);
    ctx.closePath();

    const woodGrad = ctx.createLinearGradient(0, quad.nutTop.y * h, 0, quad.nutBottom.y * h);
    woodGrad.addColorStop(0, "#3b2418");
    woodGrad.addColorStop(0.5, "#4c3020");
    woodGrad.addColorStop(1, "#331e13");
    ctx.fillStyle = woodGrad;
    ctx.fill();

    // Cream neck binding lines (strong horizontal edges for fretboard tracker)
    ctx.strokeStyle = "#e6d8be";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(quad.nutTop.x * w, quad.nutTop.y * h);
    ctx.lineTo(quad.bridgeTop.x * w, quad.bridgeTop.y * h);
    ctx.moveTo(quad.nutBottom.x * w, quad.nutBottom.y * h);
    ctx.lineTo(quad.bridgeBottom.x * w, quad.bridgeBottom.y * h);
    ctx.stroke();

    // Metallic fret wires
    for (const fl of geom.fretLines) {
      ctx.strokeStyle = fl.fret === 0 ? "#f5ead6" : "#c7ccd4";
      ctx.lineWidth = fl.fret === 0 ? 5 : 2.5;
      ctx.beginPath();
      ctx.moveTo(fl.topX * w, fl.topY * h);
      ctx.lineTo(fl.bottomX * w, fl.bottomY * h);
      ctx.stroke();
    }

    // Pearl inlay markers
    ctx.fillStyle = "#efe9db";
    for (const marker of geom.inlayMarkers) {
      if (marker.isDouble) {
        ctx.beginPath();
        ctx.arc(marker.x * w, (marker.y - 0.06) * h, 6, 0, Math.PI * 2);
        ctx.arc(marker.x * w, (marker.y + 0.06) * h, 6, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(marker.x * w, marker.y * h, 6.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 6 strings
    for (const sl of geom.stringLines) {
      ctx.strokeStyle = sl.string >= 4 ? "#d4b079" : "#d9dee6";
      ctx.lineWidth = 1 + (sl.string - 1) * 0.45;
      ctx.beginPath();
      ctx.moveTo(sl.startX * w, sl.startY * h);
      ctx.lineTo(sl.endX * w, sl.endY * h);
      ctx.stroke();
    }

    // Animated fretting hand (moves smoothly through Dm7 -> G13 -> Cmaj7 fretboard shapes)
    const phase = Math.floor(elapsedSec / 1.5) % 3;
    const fingerTargets =
      phase === 0
        ? [
            { string: 5, fret: 5 },
            { string: 3, fret: 5 },
            { string: 4, fret: 7 },
            { string: 2, fret: 6 },
          ]
        : phase === 1
          ? [
              { string: 6, fret: 3 },
              { string: 4, fret: 3 },
              { string: 3, fret: 4 },
              { string: 2, fret: 5 },
            ]
          : [
              { string: 5, fret: 3 },
              { string: 3, fret: 4 },
              { string: 4, fret: 5 },
              { string: 2, fret: 5 },
            ];

    const wristPt = projectStringFretToPoint(
      1,
      fingerTargets[0]!.fret + 1,
      geom,
    );
    const wristX = wristPt.x * w;
    const wristY = Math.min(h - 36, wristPt.y * h + 115);

    // Palm silhouette
    ctx.fillStyle = "rgba(214, 165, 132, 0.9)";
    ctx.beginPath();
    ctx.ellipse(wristX, wristY - 22, 46, 34, -0.15, 0, Math.PI * 2);
    ctx.fill();

    // 4 fretting fingers reaching onto exact string/fret positions
    for (let i = 0; i < fingerTargets.length; i += 1) {
      const target = fingerTargets[i]!;
      const microVib = Math.sin(elapsedSec * 12 + i) * 2.2;
      const tip = projectStringFretToPoint(target.string, target.fret, geom);
      const tx = tip.x * w;
      const ty = tip.y * h + microVib;

      ctx.strokeStyle = "rgba(224, 176, 142, 0.94)";
      ctx.lineWidth = 14 - i * 1.1;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(wristX + (i - 1.5) * 22, wristY - 30);
      ctx.lineTo(tx, ty);
      ctx.stroke();

      ctx.fillStyle = "#f0c6a8";
      ctx.beginPath();
      ctx.arc(tx, ty, 7.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}

/**
 * Single-camera webcam capture manager (`LOV-291`).
 *
 * Strictly manages ONE fretboard-framed video feed via `MediaRecorder` synchronized
 * to the studio Web Audio playback clock & dry-DI recording.
 */
export class SingleCameraCaptureManager {
  private stream: MediaStream | null = null;
  private simulatedSource: SimulatedFretboardCameraSource | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private activeCameraLabel = "Single Fretboard Camera";
  private activeCaptureMode: VideoCaptureMode = "webcam";
  private activeWidth = 1280;
  private activeHeight = 720;
  private activeFps = 30;
  private activeMimeType = "video/webm";

  private recordingStartPerfMs = 0;
  private recordingStartAudioOffsetSec = 0;
  private measuredVideoStartOffsetMs = 0;
  private calibratedLatencyMs = 0;
  private linkedSongId: string | null = null;

  public isPreviewActive(): boolean {
    return this.stream !== null && this.stream.active;
  }

  public isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === "recording";
  }

  public getActiveStream(): MediaStream | null {
    return this.stream;
  }

  public getActiveCaptureMode(): VideoCaptureMode {
    return this.activeCaptureMode;
  }

  public getActiveCameraLabel(): string {
    return this.activeCameraLabel;
  }

  public async enumerateVideoDevices(): Promise<VideoInputDeviceOption[]> {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== "function"
    ) {
      return [];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === "videoinput");
      return videoInputs.map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label.trim() || `Camera ${idx + 1}`,
        groupId: d.groupId,
      }));
    } catch {
      return [];
    }
  }

  public async startPreview(options?: {
    deviceId?: string;
    mode?: VideoCaptureMode;
  }): Promise<{
    stream: MediaStream;
    mode: VideoCaptureMode;
    cameraLabel: string;
    width: number;
    height: number;
    fps: number;
  }> {
    this.stopPreview();

    if (options?.mode === "simulated_fretboard") {
      return this.startSimulatedFretboardPreview();
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      throw new Error(
        "Browser webcam capture (navigator.mediaDevices.getUserMedia) is unavailable. Switch to Simulated Fretboard Cam to test offline.",
      );
    }

    const videoConstraints: MediaTrackConstraints = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 60 },
      ...(options?.deviceId && options.deviceId !== "default"
        ? { deviceId: { exact: options.deviceId } }
        : {}),
    };

    const stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false, // Audio is captured strictly from calibrated dry-DI interface
    });

    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.();
    this.stream = stream;
    this.activeCaptureMode = "webcam";
    this.activeCameraLabel = track?.label?.trim() || "Single Webcam";
    this.activeWidth = settings?.width || 1280;
    this.activeHeight = settings?.height || 720;
    this.activeFps = settings?.frameRate ? Math.round(settings.frameRate) : 30;

    return {
      stream,
      mode: this.activeCaptureMode,
      cameraLabel: this.activeCameraLabel,
      width: this.activeWidth,
      height: this.activeHeight,
      fps: this.activeFps,
    };
  }

  public startSimulatedFretboardPreview(): {
    stream: MediaStream;
    mode: VideoCaptureMode;
    cameraLabel: string;
    width: number;
    height: number;
    fps: number;
  } {
    this.stopPreview();
    const sim = new SimulatedFretboardCameraSource(960, 540);
    const stream = sim.start();
    this.simulatedSource = sim;
    this.stream = stream;
    this.activeCaptureMode = "simulated_fretboard";
    this.activeCameraLabel = "Simulated Fretboard Cam (12-Fret)";
    this.activeWidth = 960;
    this.activeHeight = 540;
    this.activeFps = 30;

    return {
      stream,
      mode: this.activeCaptureMode,
      cameraLabel: this.activeCameraLabel,
      width: this.activeWidth,
      height: this.activeHeight,
      fps: this.activeFps,
    };
  }

  public stopPreview(): void {
    if (this.recorder && this.recorder.state !== "inactive") {
      try {
        this.recorder.stop();
      } catch {
        // Ignore
      }
    }
    this.recorder = null;
    this.chunks = [];

    if (this.simulatedSource) {
      this.simulatedSource.stop();
      this.simulatedSource = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }

  /**
   * Starts `MediaRecorder` synchronized to the Web Audio clock anchor (`audioStartPerfMs`).
   */
  public startRecording(params: {
    audioStartOffsetSeconds: number;
    calibratedLatencyMs: number;
    songId?: string | null;
    /** `performance.now()` timestamp captured at the instant Web Audio DI recording started. */
    audioClockStartPerfMs?: number;
  }): void {
    if (!this.stream || !this.stream.active) {
      throw new Error("Start camera preview before recording a practice video.");
    }
    if (typeof MediaRecorder === "undefined") {
      throw new Error("MediaRecorder API is unavailable in this browser.");
    }

    const mimeType = pickSupportedVideoMimeType();
    this.activeMimeType = mimeType;
    this.chunks = [];
    this.recordingStartAudioOffsetSec = Math.max(0, params.audioStartOffsetSeconds);
    this.calibratedLatencyMs = Math.max(0, params.calibratedLatencyMs);
    this.linkedSongId = params.songId ?? null;

    const refPerfMs = params.audioClockStartPerfMs ?? performance.now();
    this.recordingStartPerfMs = performance.now();
    this.measuredVideoStartOffsetMs = 0;

    const options: MediaRecorderOptions = {
      videoBitsPerSecond: 2_500_000,
    };
    if (
      typeof MediaRecorder.isTypeSupported === "function" &&
      MediaRecorder.isTypeSupported(mimeType)
    ) {
      options.mimeType = mimeType;
    }

    const recorder = new MediaRecorder(this.stream, options);
    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };
    recorder.onstart = () => {
      const startedAt = performance.now();
      this.recordingStartPerfMs = startedAt;
      // Measure actual MediaRecorder startup latency relative to Web Audio DI start
      this.measuredVideoStartOffsetMs = Number((startedAt - refPerfMs).toFixed(2));
    };

    this.recorder = recorder;
    recorder.start(250); // 250 ms timeslices for reliable WebM container flushing
  }

  public async stopRecording(): Promise<VideoRecordingStopResult> {
    const recorder = this.recorder;
    if (!recorder) {
      throw new Error("No active video recording to stop.");
    }

    const stopPerfMs = performance.now();
    const durationSeconds = Math.max(
      0.2,
      Number(((stopPerfMs - this.recordingStartPerfMs) / 1000).toFixed(3)),
    );

    const blob = await new Promise<Blob>((resolve, reject) => {
      const onStop = () => {
        recorder.removeEventListener("stop", onStop);
        recorder.removeEventListener("error", onError);
        const type = recorder.mimeType || this.activeMimeType || "video/webm";
        resolve(new Blob(this.chunks, { type }));
      };
      const onError = () => {
        recorder.removeEventListener("stop", onStop);
        recorder.removeEventListener("error", onError);
        reject(new Error("MediaRecorder failed while finalizing video take."));
      };
      recorder.addEventListener("stop", onStop);
      recorder.addEventListener("error", onError);
      if (recorder.state !== "inactive") {
        recorder.stop();
      } else {
        onStop();
      }
    });

    this.recorder = null;
    this.chunks = [];

    const finalMime = blob.type || this.activeMimeType || "video/webm";
    const sync: VideoSyncMetadata = {
      durationSeconds,
      fps: this.activeFps,
      width: this.activeWidth,
      height: this.activeHeight,
      mimeType: finalMime,
      audioStartOffsetSeconds: this.recordingStartAudioOffsetSec,
      videoStartOffsetMs: this.measuredVideoStartOffsetMs,
      calibratedLatencyMs: this.calibratedLatencyMs,
      songId: this.linkedSongId,
      cameraLabel: this.activeCameraLabel,
      captureMode: this.activeCaptureMode,
      recordedAt: new Date().toISOString(),
    };

    return {
      blob,
      mimeType: finalMime,
      sync,
    };
  }
}

let captureManagerSingleton: SingleCameraCaptureManager | null = null;

export function getSingleCameraCaptureManager(): SingleCameraCaptureManager {
  if (!captureManagerSingleton) {
    captureManagerSingleton = new SingleCameraCaptureManager();
  }
  return captureManagerSingleton;
}
