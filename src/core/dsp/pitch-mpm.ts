/**
 * McLeod Pitch Method (MPM) monophonic pitch estimator tuned for electric guitar dry DI.
 * Covers standard and drop tunings (65 Hz / C2 through 1500 Hz / F#6, including E2-E6).
 * Uses FFT-accelerated Normalized Square Difference Function (NSDF) + parabolic peak interpolation.
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { midiToNoteName } from "../music/constants";
import { Radix2Fft, isPowerOfTwo } from "./fft";

export const DEFAULT_MIN_GUITAR_HZ = 65; // Covers Drop C2 (65.4 Hz), Drop D2 (73.4 Hz), E2 (82.4 Hz)
export const DEFAULT_MAX_GUITAR_HZ = 1500; // Covers E6 (1318.5 Hz) and 24-fret bends
export const DEFAULT_MPM_WINDOW_SIZE = 2048;
export const DEFAULT_NOISE_GATE_DB = -50;

export interface MpmPitchConfig {
  sampleRate: number;
  windowSize?: number;
  minFrequencyHz?: number;
  maxFrequencyHz?: number;
  clarityCutoff?: number;
  clarityThreshold?: number;
  noiseGateDb?: number;
  a4Hz?: number;
}

export interface PitchEstimate {
  frequencyHz: number | null;
  midiFloat: number | null;
  nearestMidi: number | null;
  noteName: string | null;
  centsDeviation: number | null;
  confidence: number; // 0..1
  clarity: number; // raw NSDF peak 0..1
  rms: number; // linear 0..1
  rmsDb: number; // -96..0 dBFS
  gated: boolean;
}

export function linearToDbfs(linear: number, floorDb = -96): number {
  if (!Number.isFinite(linear) || linear <= 0) return floorDb;
  const db = 20 * Math.log10(linear);
  return Math.max(floorDb, Math.min(0, db));
}

export function dbfsToLinear(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.pow(10, db / 20);
}

export function frequencyToMidiFloat(freqHz: number, a4Hz = 440): number {
  return 69 + 12 * Math.log2(freqHz / a4Hz);
}

export function midiFloatToFrequency(midiFloat: number, a4Hz = 440): number {
  return a4Hz * Math.pow(2, (midiFloat - 69) / 12);
}

export function computeCentsError(detectedMidiFloat: number, targetMidi: number): number {
  return (detectedMidiFloat - targetMidi) * 100;
}

interface KeyMaximum {
  lag: number;
  value: number;
}

export class MpmPitchDetector {
  public readonly sampleRate: number;
  public readonly windowSize: number;
  public readonly minFrequencyHz: number;
  public readonly maxFrequencyHz: number;
  public readonly clarityCutoff: number;
  public readonly clarityThreshold: number;
  public readonly a4Hz: number;

  private noiseGateDb: number;
  private noiseGateLinear: number;

  private readonly fft: Radix2Fft;
  private readonly centered: Float32Array;
  private readonly fftReal: Float32Array;
  private readonly fftImag: Float32Array;
  private readonly nsdf: Float32Array;
  private readonly minLag: number;
  private readonly maxLag: number;

  constructor(config: MpmPitchConfig) {
    if (!Number.isFinite(config.sampleRate) || config.sampleRate <= 0) {
      throw new RangeError(`Invalid sampleRate: ${config.sampleRate}`);
    }

    const windowSize = config.windowSize ?? DEFAULT_MPM_WINDOW_SIZE;
    if (!isPowerOfTwo(windowSize) || windowSize < 256) {
      throw new RangeError(
        `MpmPitchDetector windowSize must be a power of 2 >= 256, received ${windowSize}`,
      );
    }

    this.sampleRate = config.sampleRate;
    this.windowSize = windowSize;
    this.minFrequencyHz = Math.max(30, config.minFrequencyHz ?? DEFAULT_MIN_GUITAR_HZ);
    this.maxFrequencyHz = Math.min(
      this.sampleRate * 0.45,
      config.maxFrequencyHz ?? DEFAULT_MAX_GUITAR_HZ,
    );
    this.clarityCutoff = config.clarityCutoff ?? 0.93;
    this.clarityThreshold = config.clarityThreshold ?? 0.52;
    this.a4Hz = config.a4Hz ?? 440;

    this.noiseGateDb = config.noiseGateDb ?? DEFAULT_NOISE_GATE_DB;
    this.noiseGateLinear = dbfsToLinear(this.noiseGateDb);

    // Zero-padded 2*W FFT computes exact linear autocorrelation in O(W log W)
    this.fft = new Radix2Fft(windowSize * 2);
    this.centered = new Float32Array(windowSize);
    this.fftReal = new Float32Array(windowSize * 2);
    this.fftImag = new Float32Array(windowSize * 2);
    this.nsdf = new Float32Array(windowSize);

    this.minLag = Math.max(2, Math.floor(this.sampleRate / this.maxFrequencyHz));
    this.maxLag = Math.min(
      windowSize - 3,
      Math.ceil(this.sampleRate / this.minFrequencyHz),
    );
  }

  public getNoiseGateDb(): number {
    return this.noiseGateDb;
  }

  public setNoiseGateDb(db: number): void {
    if (!Number.isFinite(db)) return;
    this.noiseGateDb = Math.max(-90, Math.min(-6, db));
    this.noiseGateLinear = dbfsToLinear(this.noiseGateDb);
  }

  /**
   * Estimates fundamental frequency and pitch confidence for a mono audio frame
   * of length `>= windowSize` (or shorter, zero-padded to windowSize).
   */
  public detect(frame: Float32Array): PitchEstimate {
    const w = this.windowSize;
    const len = Math.min(w, frame.length);

    // 1. Remove DC offset and compute frame RMS
    let mean = 0;
    for (let i = 0; i < len; i += 1) {
      mean += frame[i] ?? 0;
    }
    mean /= Math.max(1, len);

    let sumSq = 0;
    const centered = this.centered;
    for (let i = 0; i < len; i += 1) {
      const v = (frame[i] ?? 0) - mean;
      centered[i] = v;
      sumSq += v * v;
    }
    for (let i = len; i < w; i += 1) {
      centered[i] = 0;
    }

    const rms = Math.sqrt(sumSq / Math.max(1, len));
    const rmsDb = linearToDbfs(rms);

    if (rms < this.noiseGateLinear || sumSq <= 1e-12) {
      return {
        frequencyHz: null,
        midiFloat: null,
        nearestMidi: null,
        noteName: null,
        centsDeviation: null,
        confidence: 0,
        clarity: 0,
        rms,
        rmsDb,
        gated: true,
      };
    }

    // 2. Autocorrelation r(tau) via zero-padded FFT
    const fftSize = w * 2;
    const re = this.fftReal;
    const im = this.fftImag;
    for (let i = 0; i < w; i += 1) {
      re[i] = centered[i] ?? 0;
      im[i] = 0;
    }
    for (let i = w; i < fftSize; i += 1) {
      re[i] = 0;
      im[i] = 0;
    }

    this.fft.forward(re, im);
    for (let i = 0; i < fftSize; i += 1) {
      const rv = re[i] ?? 0;
      const iv = im[i] ?? 0;
      re[i] = rv * rv + iv * iv;
      im[i] = 0;
    }
    this.fft.inverse(re, im);

    // 3. Normalized Square Difference Function n'(tau) = 2*r(tau) / m(tau)
    const nsdf = this.nsdf;
    const scanLimit = Math.min(w - 1, this.maxLag + 2);
    let m = 2 * sumSq;
    nsdf[0] = 1;
    for (let tau = 1; tau <= scanLimit; tau += 1) {
      const left = centered[tau - 1] ?? 0;
      const right = centered[w - tau] ?? 0;
      m -= left * left + right * right;
      nsdf[tau] = m > 1e-12 ? (2 * (re[tau] ?? 0)) / m : 0;
    }

    // 4. Find key maxima after the first negative zero-crossing
    let tau = 1;
    while (tau <= scanLimit && (nsdf[tau] ?? 0) > 0) {
      tau += 1;
    }

    const keyMaxima: KeyMaximum[] = [];
    let inPositiveLobe = false;
    let lobeBestLag = 0;
    let lobeBestVal = -Infinity;

    for (; tau <= scanLimit; tau += 1) {
      const val = nsdf[tau] ?? 0;
      if (val > 0) {
        if (!inPositiveLobe) {
          inPositiveLobe = true;
          lobeBestLag = tau;
          lobeBestVal = val;
        } else if (val > lobeBestVal) {
          lobeBestLag = tau;
          lobeBestVal = val;
        }
      } else if (inPositiveLobe) {
        if (lobeBestLag >= this.minLag && lobeBestLag <= this.maxLag) {
          keyMaxima.push({ lag: lobeBestLag, value: lobeBestVal });
        }
        inPositiveLobe = false;
        lobeBestVal = -Infinity;
      }
    }
    if (inPositiveLobe && lobeBestLag >= this.minLag && lobeBestLag <= this.maxLag) {
      keyMaxima.push({ lag: lobeBestLag, value: lobeBestVal });
    }

    if (keyMaxima.length === 0) {
      return {
        frequencyHz: null,
        midiFloat: null,
        nearestMidi: null,
        noteName: null,
        centsDeviation: null,
        confidence: 0,
        clarity: 0,
        rms,
        rmsDb,
        gated: false,
      };
    }

    // 5. Select highest peak and first key maximum above clarityCutoff * maxPeak
    let highestPeak = 0;
    for (const peak of keyMaxima) {
      if (peak.value > highestPeak) highestPeak = peak.value;
    }

    if (highestPeak < this.clarityThreshold) {
      return {
        frequencyHz: null,
        midiFloat: null,
        nearestMidi: null,
        noteName: null,
        centsDeviation: null,
        confidence: Math.max(0, Math.min(1, highestPeak)),
        clarity: Math.max(0, Math.min(1, highestPeak)),
        rms,
        rmsDb,
        gated: false,
      };
    }

    const cutoff = this.clarityCutoff * highestPeak;
    let selected = keyMaxima[0]!;
    for (const peak of keyMaxima) {
      if (peak.value >= cutoff) {
        selected = peak;
        break;
      }
    }

    // Octave-error protection for harmonic-rich plucked guitar strings:
    // If lag 2*tau (one octave lower) has noticeably higher NSDF clarity than tau,
    // tau was the 2nd harmonic where odd harmonics inverted phase.
    const doubleLagTarget = selected.lag * 2;
    if (doubleLagTarget <= this.maxLag) {
      const tolerance = Math.max(2, Math.round(doubleLagTarget * 0.03));
      for (const peak of keyMaxima) {
        if (
          Math.abs(peak.lag - doubleLagTarget) <= tolerance &&
          peak.value > selected.value + 0.02
        ) {
          selected = peak;
          break;
        }
      }
    }

    // 6. Parabolic interpolation around selected lag for sub-cent precision
    const lag = selected.lag;
    const prev = nsdf[lag - 1] ?? selected.value;
    const curr = nsdf[lag] ?? selected.value;
    const next = nsdf[lag + 1] ?? selected.value;
    const denom = prev - 2 * curr + next;
    let delta = 0;
    if (Math.abs(denom) > 1e-12) {
      delta = (0.5 * (prev - next)) / denom;
      delta = Math.max(-0.5, Math.min(0.5, delta));
    }

    const refinedLag = lag + delta;
    const frequencyHz = this.sampleRate / refinedLag;

    if (frequencyHz < this.minFrequencyHz || frequencyHz > this.maxFrequencyHz) {
      return {
        frequencyHz: null,
        midiFloat: null,
        nearestMidi: null,
        noteName: null,
        centsDeviation: null,
        confidence: 0,
        clarity: Math.max(0, Math.min(1, selected.value)),
        rms,
        rmsDb,
        gated: false,
      };
    }

    const midiFloat = frequencyToMidiFloat(frequencyHz, this.a4Hz);
    const nearestMidi = Math.round(midiFloat);
    const centsDeviation = computeCentsError(midiFloat, nearestMidi);
    const clarity = Math.max(0, Math.min(1, selected.value));

    // Confidence scales clarity cleanly, slightly discounted only very close to the noise gate
    const headroomDb = Math.max(0, rmsDb - this.noiseGateDb);
    const snrFactor = headroomDb >= 6 ? 1 : 0.7 + (headroomDb / 6) * 0.3;
    const confidence = Math.max(0, Math.min(1, clarity * snrFactor));

    return {
      frequencyHz,
      midiFloat,
      nearestMidi,
      noteName: midiToNoteName(nearestMidi),
      centsDeviation,
      confidence,
      clarity,
      rms,
      rmsDb,
      gated: false,
    };
  }
}

export function detectPitchMpm(
  frame: Float32Array,
  config: MpmPitchConfig,
): PitchEstimate {
  const detector = new MpmPitchDetector(config);
  return detector.detect(frame);
}
