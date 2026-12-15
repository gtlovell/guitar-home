/**
 * Spectral-flux + High-Frequency Content (HFC) onset detector tuned for electric guitar
 * pick attacks on dry DI signals.
 *
 * Uses 2-frame SuperFlux time-domain max filtering to reject string vibrato and decay
 * ripples while resolving clean pick attacks within +/- 5 ms.
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { Radix2Fft, createHannWindow, isPowerOfTwo } from "./fft";
import { DEFAULT_NOISE_GATE_DB, dbfsToLinear, linearToDbfs } from "./pitch-mpm";

export const DEFAULT_ONSET_FFT_SIZE = 256;
export const DEFAULT_ONSET_HOP_SIZE = 128;

export interface OnsetDetectorConfig {
  sampleRate: number;
  fftSize?: number;
  hopSize?: number;
  noiseGateDb?: number;
  /** Minimum absolute log-spectral flux required to trigger an onset. */
  fluxFloor?: number;
  /** Multiplier applied to sliding local median flux baseline. */
  adaptiveMultiplier?: number;
  /** Minimum gap between two detected pick onsets in milliseconds. */
  minInterOnsetMs?: number;
  /** Minimum Hz included in spectral flux calculation (filters 50/60 Hz hum). */
  minFluxHz?: number;
  /** Maximum Hz included in spectral flux calculation. */
  maxFluxHz?: number;
  /** Log compression gamma for dynamic range invariance across soft/hard picks. */
  logGamma?: number;
  /** Relative HFC weighting slope across the active frequency range. */
  hfcWeight?: number;
}

export interface OnsetFrameResult {
  isOnset: boolean;
  /** Refined onset timestamp in seconds (relative to stream start) when `isOnset` is true. */
  onsetTimeSec: number | null;
  /** Frame end timestamp in seconds. */
  frameTimeSec: number;
  /** Current normalized spectral flux value. */
  flux: number;
  /** Active adaptive threshold for this frame. */
  threshold: number;
  /** Strength ratio `flux / max(threshold, 1e-6)` when `isOnset` is true, else 0. */
  strength: number;
  /** Current hop RMS (linear). */
  rms: number;
  /** Current hop RMS in dBFS. */
  rmsDb: number;
}

export interface OnsetEvent {
  timeSec: number;
  strength: number;
  flux: number;
  rms: number;
  rmsDb: number;
}

export class SpectralFluxOnsetDetector {
  public readonly sampleRate: number;
  public readonly fftSize: number;
  public readonly hopSize: number;

  private noiseGateDb: number;
  private noiseGateLinear: number;
  private readonly fluxFloor: number;
  private readonly adaptiveMultiplier: number;
  private readonly minInterOnsetSamples: number;
  private readonly logGamma: number;
  private readonly hfcWeight: number;

  private readonly fft: Radix2Fft;
  private readonly window: Float32Array;
  private readonly ringFrame: Float32Array;
  private readonly scratchReal: Float32Array;
  private readonly scratchImag: Float32Array;
  private readonly magSpectrum: Float32Array;
  private readonly prevLogSpec1: Float32Array;
  private readonly prevLogSpec2: Float32Array;
  private readonly currLogSpec: Float32Array;

  private readonly minBin: number;
  private readonly maxBin: number;
  private readonly binWeights: Float32Array;

  // Sliding history for adaptive threshold (median + mean hybrid)
  private readonly historySize = 18;
  private readonly fluxHistory: Float32Array;
  private readonly sortedScratch: Float32Array;
  private historyIndex = 0;
  private historyFilled = 0;

  // 1-frame lookahead state for crisp local-maximum peak picking
  private prevFlux = 0;
  private prevPrevFlux = 0;
  private prevRms = 0;
  private prevHopAttackOffsetSamples = 0;
  private prevFrameEndSample = 0;
  private prevThreshold = 0;
  private prevPrevRms = 0;
  private prevWasBelowGate = true;

  // Rolling quiet-tail tracker for rejecting decaying string ripples
  private smoothedRms = 0;
  private lastOnsetSample = -Infinity;
  private totalSamplesProcessed = 0;
  private hopFill = 0;
  private readonly hopBuffer: Float32Array;

  constructor(config: OnsetDetectorConfig) {
    if (!Number.isFinite(config.sampleRate) || config.sampleRate <= 0) {
      throw new RangeError(`Invalid sampleRate: ${config.sampleRate}`);
    }

    const fftSize = config.fftSize ?? DEFAULT_ONSET_FFT_SIZE;
    const hopSize = config.hopSize ?? DEFAULT_ONSET_HOP_SIZE;
    if (!isPowerOfTwo(fftSize) || fftSize < 128) {
      throw new RangeError(
        `SpectralFluxOnsetDetector fftSize must be a power of 2 >= 128, received ${fftSize}`,
      );
    }
    if (hopSize <= 0 || hopSize > fftSize) {
      throw new RangeError(
        `SpectralFluxOnsetDetector hopSize (${hopSize}) must be in (0, fftSize]`,
      );
    }

    this.sampleRate = config.sampleRate;
    this.fftSize = fftSize;
    this.hopSize = hopSize;

    this.noiseGateDb = config.noiseGateDb ?? DEFAULT_NOISE_GATE_DB;
    this.noiseGateLinear = dbfsToLinear(this.noiseGateDb);
    this.fluxFloor = config.fluxFloor ?? 0.32;
    this.adaptiveMultiplier = config.adaptiveMultiplier ?? 2.6;
    const minInterOnsetMs = config.minInterOnsetMs ?? 55;
    this.minInterOnsetSamples = Math.round((minInterOnsetMs * this.sampleRate) / 1000);
    this.logGamma = config.logGamma ?? 30;
    this.hfcWeight = config.hfcWeight ?? 1.25;

    this.fft = new Radix2Fft(fftSize);
    this.window = createHannWindow(fftSize);
    this.ringFrame = new Float32Array(fftSize);
    this.scratchReal = new Float32Array(fftSize);
    this.scratchImag = new Float32Array(fftSize);

    const bins = (fftSize >> 1) + 1;
    this.magSpectrum = new Float32Array(bins);
    this.prevLogSpec1 = new Float32Array(bins);
    this.prevLogSpec2 = new Float32Array(bins);
    this.currLogSpec = new Float32Array(bins);

    const binHz = this.sampleRate / fftSize;
    const minFluxHz = config.minFluxHz ?? 300;
    const maxFluxHz = Math.min(this.sampleRate * 0.45, config.maxFluxHz ?? 11000);
    this.minBin = Math.max(1, Math.floor(minFluxHz / binHz));
    this.maxBin = Math.min(bins - 1, Math.ceil(maxFluxHz / binHz));

    this.binWeights = new Float32Array(bins);
    const binSpan = Math.max(1, this.maxBin - this.minBin);
    for (let k = this.minBin; k <= this.maxBin; k += 1) {
      const norm = (k - this.minBin) / binSpan;
      // Emphasize upper pick-transient frequencies while retaining fundamental attack
      this.binWeights[k] = 1 + this.hfcWeight * norm;
    }

    this.fluxHistory = new Float32Array(this.historySize);
    this.sortedScratch = new Float32Array(this.historySize);
    this.hopBuffer = new Float32Array(hopSize);
  }

  public getNoiseGateDb(): number {
    return this.noiseGateDb;
  }

  public setNoiseGateDb(db: number): void {
    if (!Number.isFinite(db)) return;
    this.noiseGateDb = Math.max(-90, Math.min(-6, db));
    this.noiseGateLinear = dbfsToLinear(this.noiseGateDb);
  }

  public reset(): void {
    this.ringFrame.fill(0);
    this.prevLogSpec1.fill(0);
    this.prevLogSpec2.fill(0);
    this.currLogSpec.fill(0);
    this.fluxHistory.fill(0);
    this.historyIndex = 0;
    this.historyFilled = 0;
    this.prevFlux = 0;
    this.prevPrevFlux = 0;
    this.prevRms = 0;
    this.prevPrevRms = 0;
    this.prevHopAttackOffsetSamples = 0;
    this.prevFrameEndSample = 0;
    this.prevThreshold = this.fluxFloor;
    this.prevWasBelowGate = true;
    this.smoothedRms = 0;
    this.lastOnsetSample = -Infinity;
    this.totalSamplesProcessed = 0;
    this.hopFill = 0;
  }

  /**
   * Feeds an arbitrary-length sample block and returns one result per completed hop.
   */
  public processSamples(samples: Float32Array): OnsetFrameResult[] {
    const results: OnsetFrameResult[] = [];
    let offset = 0;
    while (offset < samples.length) {
      const remaining = this.hopSize - this.hopFill;
      const toCopy = Math.min(remaining, samples.length - offset);
      this.hopBuffer.set(samples.subarray(offset, offset + toCopy), this.hopFill);
      this.hopFill += toCopy;
      offset += toCopy;

      if (this.hopFill === this.hopSize) {
        results.push(this.processHop(this.hopBuffer));
        this.hopFill = 0;
      }
    }
    return results;
  }

  /**
   * Processes a single hop of length `this.hopSize`.
   */
  public processHop(hop: Float32Array): OnsetFrameResult {
    const h = this.hopSize;
    const n = this.fftSize;

    // Shift ring frame left by hopSize and append new hop
    if (h < n) {
      this.ringFrame.copyWithin(0, h);
    }
    this.ringFrame.set(hop, n - h);
    this.totalSamplesProcessed += h;

    // Measure hop RMS & locate earliest attack sample inside the hop for sub-hop timing precision
    let sumSq = 0;
    let hopPeak = 0;
    for (let i = 0; i < h; i += 1) {
      const s = hop[i] ?? 0;
      const abs = Math.abs(s);
      if (abs > hopPeak) hopPeak = abs;
      sumSq += s * s;
    }
    const hopRms = Math.sqrt(sumSq / h);
    const hopRmsDb = linearToDbfs(hopRms);

    let attackOffsetInHop = Math.floor(h * 0.25);
    if (hopPeak > this.noiseGateLinear) {
      const attackCross = Math.max(this.noiseGateLinear, hopPeak * 0.22);
      for (let i = 0; i < h; i += 1) {
        if (Math.abs(hop[i] ?? 0) >= attackCross) {
          attackOffsetInHop = i;
          break;
        }
      }
    }

    // Compute FFT magnitudes and log-compressed spectrum
    this.fft.computeMagnitudeSpectrum(
      this.ringFrame,
      this.window,
      this.scratchReal,
      this.scratchImag,
      this.magSpectrum,
    );

    const gamma = this.logGamma;
    let fluxSum = 0;
    let weightSum = 0;

    for (let k = this.minBin; k <= this.maxBin; k += 1) {
      const mag = this.magSpectrum[k] ?? 0;
      const logMag = Math.log1p(gamma * mag);
      this.currLogSpec[k] = logMag;

      // 2-frame SuperFlux max reference suppresses vibrato & harmonic beating
      const ref = Math.max(this.prevLogSpec1[k] ?? 0, this.prevLogSpec2[k] ?? 0);
      const diff = logMag - ref;
      const w = this.binWeights[k] ?? 1;
      weightSum += w;
      if (diff > 0) {
        fluxSum += w * diff;
      }
    }

    const flux = weightSum > 0 ? fluxSum / weightSum : 0;

    // Rotate spectral history
    this.prevLogSpec2.set(this.prevLogSpec1);
    this.prevLogSpec1.set(this.currLogSpec);

    // Compute adaptive threshold from sliding median of prior flux frames
    const medianFlux = this.computeHistoryMedian();
    const threshold = this.fluxFloor + this.adaptiveMultiplier * medianFlux;

    // Peak-pick on the 1-frame lookahead candidate (prevFlux)
    let isOnset = false;
    let onsetTimeSec: number | null = null;
    let strength = 0;

    const candidateFlux = this.prevFlux;
    const candidateThreshold = this.prevThreshold;
    const candidateRms = Math.max(this.prevRms, hopRms);
    const isLocalMax =
      candidateFlux > 0 &&
      candidateFlux >= this.prevPrevFlux &&
      candidateFlux > flux;

    if (
      isLocalMax &&
      candidateFlux > candidateThreshold &&
      candidateRms >= this.noiseGateLinear * 1.4
    ) {
      // Backtrack timestamp to the physical pick attack inside the candidate hop
      // Accounting for the Hann window centering (half-window lead is ~h samples)
      const candidateSample = Math.max(
        0,
        this.prevFrameEndSample - h + this.prevHopAttackOffsetSamples,
      );

      const refractoryOk =
        candidateSample - this.lastOnsetSample >= this.minInterOnsetSamples;

      // Reject false triggers on quiet string decay ripples or tonal legato pitch shifts:
      // Real pick attacks either wake from silence/gate, show a crisp RMS transient jump,
      // or produce a strong broadband high-frequency pick click (> 2.2x adaptive threshold).
      const energyRising =
        this.prevWasBelowGate ||
        candidateRms > this.prevPrevRms * 1.18 ||
        candidateFlux > candidateThreshold * 2.2;

      if (refractoryOk && energyRising) {
        isOnset = true;
        onsetTimeSec = candidateSample / this.sampleRate;
        strength = candidateFlux / Math.max(candidateThreshold, 1e-6);
        this.lastOnsetSample = candidateSample;
      }
    }

    // Update adaptive history & smoothed RMS AFTER evaluating candidate
    this.fluxHistory[this.historyIndex] = flux;
    this.historyIndex = (this.historyIndex + 1) % this.historySize;
    if (this.historyFilled < this.historySize) {
      this.historyFilled += 1;
    }

    // Fast attack, slow decay RMS envelope tracker
    const alpha = hopRms > this.smoothedRms ? 0.35 : 0.06;
    this.smoothedRms = this.smoothedRms * (1 - alpha) + hopRms * alpha;

    // Advance 1-frame lookahead registers
    this.prevPrevFlux = this.prevFlux;
    this.prevFlux = flux;
    this.prevPrevRms = this.prevRms;
    this.prevRms = hopRms;
    this.prevWasBelowGate = hopRms < this.noiseGateLinear;
    this.prevHopAttackOffsetSamples = attackOffsetInHop;
    this.prevFrameEndSample = this.totalSamplesProcessed;
    this.prevThreshold = threshold;

    return {
      isOnset,
      onsetTimeSec,
      frameTimeSec: this.totalSamplesProcessed / this.sampleRate,
      flux: isOnset ? candidateFlux : flux,
      threshold: isOnset ? candidateThreshold : threshold,
      strength,
      rms: hopRms,
      rmsDb: hopRmsDb,
    };
  }

  private computeHistoryMedian(): number {
    const count = this.historyFilled;
    if (count === 0) return 0;
    const scratch = this.sortedScratch;
    for (let i = 0; i < count; i += 1) {
      scratch[i] = this.fluxHistory[i] ?? 0;
    }
    // Insertion sort on <= 18 elements is tiny and allocation-free
    for (let i = 1; i < count; i += 1) {
      const key = scratch[i] ?? 0;
      let j = i - 1;
      while (j >= 0 && (scratch[j] ?? 0) > key) {
        scratch[j + 1] = scratch[j] ?? 0;
        j -= 1;
      }
      scratch[j + 1] = key;
    }
    const mid = count >> 1;
    return count % 2 === 1
      ? (scratch[mid] ?? 0)
      : 0.5 * ((scratch[mid - 1] ?? 0) + (scratch[mid] ?? 0));
  }
}

/**
 * Offline convenience wrapper running the exact same streaming SpectralFluxOnsetDetector
 * over a complete mono Float32Array buffer (with 1 trailing silent hop to flush peak lookahead).
 */
export function detectOnsetsOffline(
  samples: Float32Array,
  config: OnsetDetectorConfig,
): OnsetEvent[] {
  const detector = new SpectralFluxOnsetDetector(config);
  const events: OnsetEvent[] = [];

  const frameResults = detector.processSamples(samples);
  // Flush 2 silent hops so a pick attack near the very end of the buffer is never dropped
  const flushZeros = new Float32Array(detector.hopSize * 2);
  const flushed = detector.processSamples(flushZeros);

  for (const res of [...frameResults, ...flushed]) {
    if (res.isOnset && res.onsetTimeSec !== null) {
      events.push({
        timeSec: res.onsetTimeSec,
        strength: res.strength,
        flux: res.flux,
        rms: res.rms,
        rmsDb: res.rmsDb,
      });
    }
  }

  return events;
}
