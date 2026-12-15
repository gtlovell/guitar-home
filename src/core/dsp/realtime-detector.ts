/**
 * Unified real-time monophonic pitch + spectral-flux onset detector engine.
 * Runs identically inside the browser `AudioWorkletProcessor` and inside headless
 * Node/Vitest tests over WAV fixtures.
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import {
  DEFAULT_MPM_WINDOW_SIZE,
  DEFAULT_NOISE_GATE_DB,
  MpmPitchDetector,
  type PitchEstimate,
} from "./pitch-mpm";
import {
  DEFAULT_ONSET_FFT_SIZE,
  DEFAULT_ONSET_HOP_SIZE,
  SpectralFluxOnsetDetector,
} from "./onset-detector";

export interface DetectionTelemetryFrame {
  /** Timestamp compensated by active DeviceProfile input latency (seconds). */
  timestampSec: number;
  /** Uncompensated audio-clock timestamp (seconds). */
  rawTimestampSec: number;
  frequencyHz: number | null;
  midiFloat: number | null;
  nearestMidi: number | null;
  noteName: string | null;
  centsDeviation: number | null;
  confidence: number;
  rms: number;
  rmsDb: number;
  isOnset: boolean;
  onsetTimeSec: number | null;
  onsetStrength: number;
  gated: boolean;
}

export interface RealtimeDiDetectorConfig {
  sampleRate: number;
  pitchWindowSize?: number;
  /** How often pitch is re-evaluated (in samples). Default 256 (~5.3 ms @ 48 kHz). */
  pitchHopSize?: number;
  onsetFftSize?: number;
  onsetHopSize?: number;
  noiseGateDb?: number;
  /** DeviceProfile input latency in milliseconds subtracted from reported timestamps. */
  latencyCompensationMs?: number;
  minFrequencyHz?: number;
  maxFrequencyHz?: number;
  minInterOnsetMs?: number;
}

export class RealtimeDiDetector {
  public readonly sampleRate: number;
  public readonly pitchWindowSize: number;
  public readonly pitchHopSize: number;

  private readonly pitchDetector: MpmPitchDetector;
  private readonly onsetDetector: SpectralFluxOnsetDetector;
  private readonly pitchRing: Float32Array;
  private readonly pitchFrameCopy: Float32Array;

  private ringWriteIndex = 0;
  private samplesSincePitch = 0;
  private totalSamples = 0;
  private latencyCompensationSec: number;
  private lastPitchEstimate: PitchEstimate;

  constructor(config: RealtimeDiDetectorConfig) {
    this.sampleRate = config.sampleRate;
    this.pitchWindowSize = config.pitchWindowSize ?? DEFAULT_MPM_WINDOW_SIZE;
    this.pitchHopSize = Math.max(
      128,
      config.pitchHopSize ?? 256,
    );
    this.latencyCompensationSec = Math.max(
      0,
      (config.latencyCompensationMs ?? 0) / 1000,
    );

    const noiseGateDb = config.noiseGateDb ?? DEFAULT_NOISE_GATE_DB;
    this.pitchDetector = new MpmPitchDetector({
      sampleRate: this.sampleRate,
      windowSize: this.pitchWindowSize,
      noiseGateDb,
      minFrequencyHz: config.minFrequencyHz,
      maxFrequencyHz: config.maxFrequencyHz,
    });

    this.onsetDetector = new SpectralFluxOnsetDetector({
      sampleRate: this.sampleRate,
      fftSize: config.onsetFftSize ?? DEFAULT_ONSET_FFT_SIZE,
      hopSize: config.onsetHopSize ?? DEFAULT_ONSET_HOP_SIZE,
      noiseGateDb,
      minInterOnsetMs: config.minInterOnsetMs,
    });

    this.pitchRing = new Float32Array(this.pitchWindowSize);
    this.pitchFrameCopy = new Float32Array(this.pitchWindowSize);
    this.lastPitchEstimate = {
      frequencyHz: null,
      midiFloat: null,
      nearestMidi: null,
      noteName: null,
      centsDeviation: null,
      confidence: 0,
      clarity: 0,
      rms: 0,
      rmsDb: -96,
      gated: true,
    };
  }

  public setNoiseGateDb(db: number): void {
    this.pitchDetector.setNoiseGateDb(db);
    this.onsetDetector.setNoiseGateDb(db);
  }

  public getNoiseGateDb(): number {
    return this.pitchDetector.getNoiseGateDb();
  }

  public setLatencyCompensationMs(ms: number): void {
    if (!Number.isFinite(ms)) return;
    this.latencyCompensationSec = Math.max(0, ms / 1000);
  }

  public getLatencyCompensationMs(): number {
    return this.latencyCompensationSec * 1000;
  }

  public reset(): void {
    this.pitchRing.fill(0);
    this.ringWriteIndex = 0;
    this.samplesSincePitch = 0;
    this.totalSamples = 0;
    this.onsetDetector.reset();
    this.lastPitchEstimate = {
      frequencyHz: null,
      midiFloat: null,
      nearestMidi: null,
      noteName: null,
      centsDeviation: null,
      confidence: 0,
      clarity: 0,
      rms: 0,
      rmsDb: -96,
      gated: true,
    };
  }

  /**
   * Processes a block of dry-DI mono samples (typically 128 samples in AudioWorklet).
   * `blockStartTimeSec` is the uncompensated AudioContext time of `samples[0]`.
   */
  public processBlock(
    samples: Float32Array,
    blockStartTimeSec?: number,
  ): DetectionTelemetryFrame[] {
    const startSample = this.totalSamples;
    const baseTimeSec =
      blockStartTimeSec !== undefined
        ? blockStartTimeSec
        : startSample / this.sampleRate;

    const frames: DetectionTelemetryFrame[] = [];
    const hop = this.onsetDetector.hopSize;

    // Process in onset-hop chunks so pitch & onset timestamps stay tightly synchronized
    let offset = 0;
    while (offset < samples.length) {
      const chunkLen = Math.min(hop, samples.length - offset);
      const chunk = samples.subarray(offset, offset + chunkLen);

      // Write chunk into pitch ring buffer
      for (let i = 0; i < chunkLen; i += 1) {
        this.pitchRing[this.ringWriteIndex] = chunk[i] ?? 0;
        this.ringWriteIndex = (this.ringWriteIndex + 1) % this.pitchWindowSize;
      }
      this.totalSamples += chunkLen;
      this.samplesSincePitch += chunkLen;
      offset += chunkLen;

      const onsetResults = this.onsetDetector.processSamples(chunk);
      let onsetTriggered = false;
      let onsetStrength = 0;
      let onsetTimeSec: number | null = null;
      let latestRms = this.lastPitchEstimate.rms;
      let latestRmsDb = this.lastPitchEstimate.rmsDb;

      for (const o of onsetResults) {
        latestRms = o.rms;
        latestRmsDb = o.rmsDb;
        if (o.isOnset) {
          onsetTriggered = true;
          onsetStrength = o.strength;
          if (o.onsetTimeSec !== null) {
            // Translate stream-relative onset time into caller's clock domain
            const relativeOffset = o.onsetTimeSec - startSample / this.sampleRate;
            onsetTimeSec = Math.max(
              0,
              baseTimeSec + relativeOffset - this.latencyCompensationSec,
            );
          }
        }
      }

      const shouldRunPitch =
        this.samplesSincePitch >= this.pitchHopSize &&
        this.totalSamples >= Math.min(this.pitchWindowSize, 512);

      if (shouldRunPitch) {
        this.copyLinearPitchWindow();
        this.lastPitchEstimate = this.pitchDetector.detect(this.pitchFrameCopy);
        this.samplesSincePitch = 0;
      }

      if (shouldRunPitch || onsetTriggered) {
        const rawTimeSec = baseTimeSec + offset / this.sampleRate;
        const compensatedTimeSec = Math.max(
          0,
          rawTimeSec - this.latencyCompensationSec,
        );
        const est = this.lastPitchEstimate;

        frames.push({
          timestampSec: compensatedTimeSec,
          rawTimestampSec: rawTimeSec,
          frequencyHz: est.frequencyHz,
          midiFloat: est.midiFloat,
          nearestMidi: est.nearestMidi,
          noteName: est.noteName,
          centsDeviation: est.centsDeviation,
          confidence: est.confidence,
          rms: shouldRunPitch ? est.rms : latestRms,
          rmsDb: shouldRunPitch ? est.rmsDb : latestRmsDb,
          isOnset: onsetTriggered,
          onsetTimeSec: onsetTriggered ? (onsetTimeSec ?? compensatedTimeSec) : null,
          onsetStrength: onsetTriggered ? onsetStrength : 0,
          gated: est.gated && !onsetTriggered,
        });
      }
    }

    return frames;
  }

  private copyLinearPitchWindow(): void {
    const w = this.pitchWindowSize;
    const head = this.ringWriteIndex;
    const firstPartLen = w - head;
    this.pitchFrameCopy.set(this.pitchRing.subarray(head, w), 0);
    if (head > 0) {
      this.pitchFrameCopy.set(this.pitchRing.subarray(0, head), firstPartLen);
    }
  }
}
