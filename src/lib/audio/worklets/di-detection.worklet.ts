/**
 * Real-time Dry-DI Capture, Metering, Pitch (MPM) & Spectral-Flux Onset AudioWorkletProcessor.
 *
 * Imports the exact same pure-TS `RealtimeDiDetector` from `src/core/dsp/` that runs in
 * headless Vitest Node fixture tests, bundled via `scripts/build-worklets.mjs` into
 * `public/worklets/di-detection-processor.js`.
 */

import {
  DEFAULT_NOISE_GATE_DB,
  RealtimeDiDetector,
} from "../../../core/dsp";

export const DI_DETECTION_PROCESSOR_NAME = "guitar-home-di-detection";

type WorkletControlMessage =
  | { type: "set-recording"; recording: boolean }
  | { type: "set-noise-gate"; noiseGateDb: number }
  | { type: "set-latency-ms"; latencyMs: number }
  | { type: "set-detection-enabled"; enabled: boolean }
  | { type: "reset-detector" };

class GuitarHomeDiDetectionProcessor extends AudioWorkletProcessor {
  private readonly detector: RealtimeDiDetector;
  private recording = false;
  private detectionEnabled = true;

  // Metering accumulators (~32 ms update interval at 48 kHz)
  private meterCounter = 0;
  private peakAcc = 0;
  private sumSqAcc = 0;
  private sampleCount = 0;
  private clipping = false;

  // Throttle non-onset telemetry posts to ~30–40 Hz while sending onsets immediately
  private framesSinceTelemetryPost = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super();
    const processorOptions = (options?.processorOptions ?? {}) as {
      noiseGateDb?: number;
      latencyCompensationMs?: number;
    };

    this.detector = new RealtimeDiDetector({
      sampleRate: typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48000,
      pitchWindowSize: 2048,
      pitchHopSize: 256,
      onsetFftSize: 256,
      onsetHopSize: 128,
      noiseGateDb: processorOptions.noiseGateDb ?? DEFAULT_NOISE_GATE_DB,
      latencyCompensationMs: processorOptions.latencyCompensationMs ?? 0,
    });

    this.port.onmessage = (event: MessageEvent<WorkletControlMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "set-recording") {
        this.recording = Boolean(msg.recording);
      } else if (msg.type === "set-noise-gate") {
        this.detector.setNoiseGateDb(msg.noiseGateDb);
      } else if (msg.type === "set-latency-ms") {
        this.detector.setLatencyCompensationMs(msg.latencyMs);
      } else if (msg.type === "set-detection-enabled") {
        this.detectionEnabled = Boolean(msg.enabled);
      } else if (msg.type === "reset-detector") {
        this.detector.reset();
      }
    };
  }

  public process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const ch = input?.[0];
    if (!ch || ch.length === 0) return true;

    // 1. Live gain metering & clipping detection
    for (let i = 0; i < ch.length; i += 1) {
      const s = ch[i] ?? 0;
      const abs = Math.abs(s);
      if (abs > this.peakAcc) this.peakAcc = abs;
      if (abs >= 0.985) this.clipping = true;
      this.sumSqAcc += s * s;
      this.sampleCount += 1;
    }

    // 2. Raw PCM streaming when recording a synchronized dry-DI take
    if (this.recording) {
      const copy = new Float32Array(ch.length);
      copy.set(ch);
      this.port.postMessage({ type: "pcm", samples: copy }, [copy.buffer]);
    }

    // 3. Real-time MPM pitch + spectral-flux onset detection using shared src/core/dsp kernels
    if (this.detectionEnabled) {
      const nowSec = typeof currentTime === "number" ? currentTime : 0;
      const telemetryFrames = this.detector.processBlock(ch, nowSec);
      for (const frame of telemetryFrames) {
        if (frame.isOnset) {
          // Always emit pick-attack onset telemetry immediately
          this.port.postMessage({ type: "telemetry", frame });
          this.framesSinceTelemetryPost = 0;
        } else {
          this.framesSinceTelemetryPost += 1;
          // Emit regular pitch/tuner updates every ~4 pitch hops (~21 ms @ 48kHz)
          if (this.framesSinceTelemetryPost >= 4) {
            this.port.postMessage({ type: "telemetry", frame });
            this.framesSinceTelemetryPost = 0;
          }
        }
      }
    }

    // 4. Post RMS/peak meter every ~32 ms (12 quanta @ 48 kHz)
    this.meterCounter += 1;
    if (this.meterCounter >= 12) {
      const rms = Math.sqrt(this.sumSqAcc / Math.max(1, this.sampleCount));
      this.port.postMessage({
        type: "meter",
        rms,
        peak: this.peakAcc,
        clipping: this.clipping,
      });
      this.meterCounter = 0;
      this.peakAcc = 0;
      this.sumSqAcc = 0;
      this.sampleCount = 0;
      this.clipping = false;
    }

    return true;
  }
}

registerProcessor(DI_DETECTION_PROCESSOR_NAME, GuitarHomeDiDetectionProcessor);
