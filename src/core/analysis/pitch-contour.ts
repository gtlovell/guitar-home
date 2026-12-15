/**
 * Pluggable offline pitch-contour extraction interface and MPM reference implementation.
 *
 * Keeping contour extraction behind `PitchContourExtractor` allows plugging in an ONNX
 * neural pitch model (e.g. SwiftF0 / CREPE) later for high-gain or noisy inputs without
 * changing downstream note segmentation, bend, vibrato, or legato analyzers.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import {
  DEFAULT_MAX_GUITAR_HZ,
  DEFAULT_MIN_GUITAR_HZ,
  DEFAULT_MPM_WINDOW_SIZE,
  DEFAULT_NOISE_GATE_DB,
  MpmPitchDetector,
} from "../dsp/pitch-mpm";

export interface PitchContourPoint {
  /** Frame center timestamp in seconds (latency-compensated if requested). */
  t: number;
  /** Continuous MIDI pitch (e.g., 69.0 = A4 440 Hz), or null when unvoiced/gated. */
  midiFloat: number | null;
  /** Fundamental frequency in Hz, or null when unvoiced/gated. */
  frequencyHz: number | null;
  /** Voicing/pitch confidence in [0, 1]. */
  confidence: number;
  /** Linear frame RMS in [0, 1]. */
  rms: number;
  /** Frame RMS in dBFS (-96..0). */
  rmsDb: number;
}

export interface PitchContourOptions {
  sampleRate: number;
  /** Frame window size in samples (power of 2). Default 2048. */
  windowSize?: number;
  /** Hop step between contour frames in samples. Default 256 (~5.33 ms @ 48 kHz). */
  hopSize?: number;
  /** Minimum RMS threshold in dBFS. Default -50 dBFS. */
  noiseGateDb?: number;
  /** Minimum guitar frequency in Hz. Default 65 Hz. */
  minFrequencyHz?: number;
  /** Maximum guitar frequency in Hz. Default 1500 Hz. */
  maxFrequencyHz?: number;
  /** Optional input latency compensation subtracted from timestamps (ms). Default 0. */
  latencyCompensationMs?: number;
  /** Remove isolated 1-frame pitch glitches without smearing bends or vibrato. Default true. */
  despike?: boolean;
}

export interface PitchContourExtractor {
  readonly name: string;
  extract(samples: Float32Array, options: PitchContourOptions): PitchContourPoint[];
}

/**
 * Default offline contour extractor powered by the exact same pure-TS MPM pitch kernel
 * used in the real-time AudioWorklet.
 */
export class MpmPitchContourExtractor implements PitchContourExtractor {
  public readonly name = "mpm-nsdf";

  public extract(
    samples: Float32Array,
    options: PitchContourOptions,
  ): PitchContourPoint[] {
    const sampleRate = options.sampleRate;
    const windowSize = options.windowSize ?? DEFAULT_MPM_WINDOW_SIZE;
    const hopSize = Math.max(64, Math.floor(options.hopSize ?? 256));
    const latencyCompSec = Math.max(0, (options.latencyCompensationMs ?? 0) / 1000);

    const detector = new MpmPitchDetector({
      sampleRate,
      windowSize,
      noiseGateDb: options.noiseGateDb ?? DEFAULT_NOISE_GATE_DB,
      minFrequencyHz: options.minFrequencyHz ?? DEFAULT_MIN_GUITAR_HZ,
      maxFrequencyHz: options.maxFrequencyHz ?? DEFAULT_MAX_GUITAR_HZ,
    });

    const halfWin = windowSize >> 1;
    const frameBuf = new Float32Array(windowSize);
    const points: PitchContourPoint[] = [];

    for (let center = 0; center < samples.length; center += hopSize) {
      const start = center - halfWin;
      frameBuf.fill(0);
      const srcStart = Math.max(0, start);
      const srcEnd = Math.min(samples.length, start + windowSize);
      const dstStart = srcStart - start;
      if (srcEnd > srcStart) {
        frameBuf.set(samples.subarray(srcStart, srcEnd), dstStart);
      }

      const est = detector.detect(frameBuf);
      const t = Math.max(0, center / sampleRate - latencyCompSec);

      points.push({
        t,
        midiFloat: est.midiFloat,
        frequencyHz: est.frequencyHz,
        confidence: est.confidence,
        rms: est.rms,
        rmsDb: est.rmsDb,
      });
    }

    if (options.despike !== false && points.length >= 3) {
      despikeIsolatedPitchGlitches(points);
    }

    return points;
  }
}

/**
 * Removes isolated single-frame octave/transient pitch glitches while leaving smooth
 * bends, vibrato, and true legato jumps completely untouched.
 */
function despikeIsolatedPitchGlitches(points: PitchContourPoint[]): void {
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;
    if (
      prev.midiFloat === null ||
      curr.midiFloat === null ||
      next.midiFloat === null
    ) {
      continue;
    }

    const neighborDiff = Math.abs(prev.midiFloat - next.midiFloat);
    const midNeighbor = 0.5 * (prev.midiFloat + next.midiFloat);
    const currDeviation = Math.abs(curr.midiFloat - midNeighbor);

    // Only repair if immediate neighbors closely agree (< 0.45 semitones)
    // and the single middle frame jumped sharply (> 0.9 semitones).
    if (neighborDiff < 0.45 && currDeviation > 0.9) {
      curr.midiFloat = midNeighbor;
      curr.frequencyHz = 440 * Math.pow(2, (midNeighbor - 69) / 12);
      curr.confidence = Math.min(curr.confidence, 0.55);
    }
  }
}
