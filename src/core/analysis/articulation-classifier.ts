/**
 * Pick-vs-Legato & Muted/Ghost Transient Classifier for dry-DI guitar (M12 / LOV-289).
 * Extracts attack high-frequency burst ratio, pre-onset energy continuity, decay duration,
 * spectral centroid, and pitch harmonicity to classify each note/strum as:
 *   - `picked`: crisp pick attack transient + pitched body
 *   - `hammer_on` / `pull_off`: smooth continuous energy transition without pick spike
 *   - `palm_mute`: pitched note with damped high harmonics & rapid decay
 *   - `ghost_chuck`: percussive dead-string scratch/muted chop (low harmonicity, ultra-short decay)
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { createHannWindow, Radix2Fft } from "../dsp/fft";
import type { NoteArticulation } from "./legato-analyzer";

export type DetailedArticulationClass =
  | "picked"
  | "hammer_on"
  | "pull_off"
  | "palm_mute"
  | "ghost_chuck";

export interface TransientClassificationFeatures {
  /** Ratio of 2.2–8 kHz energy in the first 15 ms attack vs steady body. */
  hfBurstRatio: number;
  /** Ratio of RMS immediately before onset [-18ms..-2ms] to post-onset [+4ms..+32ms]. */
  preOnsetContinuity: number;
  /** Time (ms) for short-window RMS envelope to decay -12 dB below peak. */
  decayTimeMs: number;
  /** Spectral centroid (Hz) over the note body. */
  spectralCentroidHz: number;
  /** Pitch harmonicity / MPM clarity in [0, 1]. */
  harmonicity: number;
  /** Ratio of post-onset peak RMS to pre-onset RMS (dB). */
  attackJumpDb: number;
}

export interface ArticulationClassificationResult {
  articulationClass: DetailedArticulationClass;
  confidence: number;
  features: TransientClassificationFeatures;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function computeRmsRange(
  samples: Float32Array,
  startIdx: number,
  endIdx: number,
): number {
  const lo = Math.max(0, startIdx);
  const hi = Math.min(samples.length, endIdx);
  if (hi <= lo) return 0;
  let sumSq = 0;
  for (let i = lo; i < hi; i += 1) {
    const x = samples[i] ?? 0;
    sumSq += x * x;
  }
  return Math.sqrt(sumSq / (hi - lo));
}

function computeSpectralStats(
  samples: Float32Array,
  startIdx: number,
  sampleRate: number,
  fftSize = 512,
): { hfRatio: number; centroidHz: number } {
  const fft = new Radix2Fft(fftSize);
  const win = createHannWindow(fftSize);
  const buf = new Float32Array(fftSize);
  const real = new Float32Array(fftSize);
  const imag = new Float32Array(fftSize);
  const binCount = (fftSize >> 1) + 1;
  const mag = new Float32Array(binCount);

  for (let i = 0; i < fftSize; i += 1) {
    const idx = startIdx + i;
    buf[i] = idx >= 0 && idx < samples.length ? (samples[idx] ?? 0) : 0;
  }
  fft.computeMagnitudeSpectrum(buf, win, real, imag, mag);

  const binHz = sampleRate / fftSize;
  let totalMag = 0;
  let weightedFreq = 0;
  let totalEnergy = 0;
  let hfEnergy = 0;

  for (let b = 1; b < binCount; b += 1) {
    const f = b * binHz;
    const m = mag[b] ?? 0;
    const e = m * m;
    totalMag += m;
    weightedFreq += f * m;
    totalEnergy += e;
    if (f >= 2000 && f <= 8500) {
      hfEnergy += e;
    }
  }

  return {
    hfRatio: totalEnergy > 1e-12 ? hfEnergy / totalEnergy : 0,
    centroidHz: totalMag > 1e-9 ? weightedFreq / totalMag : 0,
  };
}

/**
 * Classifies an individual note/chop event in dry-DI PCM into picked, hammer_on,
 * pull_off, palm_mute, or ghost_chuck using acoustic transient & decay features.
 */
export function classifyNoteTransient(
  samples: Float32Array,
  sampleRate: number,
  params: {
    startTimeSec: number;
    endTimeSec: number;
    /** Prior segmentation hint from contour pitch-step analysis. */
    contourArticulation: NoteArticulation;
    /** Mean pitch confidence / harmonicity [0..1] from MPM contour. */
    pitchConfidence: number;
    /** Optional previous note's median MIDI to disambiguate hammer-on vs pull-off. */
    prevMidi?: number | null;
    /** Current note's median MIDI. */
    currentMidi?: number | null;
  },
): ArticulationClassificationResult {
  const onsetSample = Math.max(0, Math.round(params.startTimeSec * sampleRate));
  const endSample = Math.min(
    samples.length,
    Math.max(onsetSample + 128, Math.round(params.endTimeSec * sampleRate)),
  );
  const noteLenSamples = Math.max(128, endSample - onsetSample);

  const preStart = onsetSample - Math.round(0.018 * sampleRate);
  const preEnd = onsetSample - Math.round(0.002 * sampleRate);
  const postStart = onsetSample + Math.round(0.002 * sampleRate);
  const postEnd = Math.min(endSample, onsetSample + Math.round(0.032 * sampleRate));

  const preRms = computeRmsRange(samples, preStart, preEnd);
  const postRms = computeRmsRange(samples, postStart, postEnd);
  const preOnsetContinuity = postRms > 1e-6 ? clamp(preRms / postRms, 0, 2) : 0;
  const attackJumpDb =
    postRms > 1e-6
      ? 20 * Math.log10((postRms + 1e-6) / (preRms + 1e-6))
      : 0;

  // Spectral comparison: initial 14ms attack vs body [+22ms]
  const attackSpec = computeSpectralStats(samples, onsetSample, sampleRate, 512);
  const bodyOffset = Math.min(
    Math.max(onsetSample, endSample - 512),
    onsetSample + Math.round(0.022 * sampleRate),
  );
  const bodySpec = computeSpectralStats(samples, bodyOffset, sampleRate, 512);
  const hfBurstRatio =
    attackSpec.hfRatio / Math.max(0.02, bodySpec.hfRatio + 0.02);

  // Measure -12 dB envelope decay time from peak inside the note window
  const envWin = Math.max(32, Math.round(0.006 * sampleRate));
  let peakEnv = 0;
  let peakRelSample = 0;
  const maxScanSamples = Math.min(noteLenSamples, Math.round(0.35 * sampleRate));
  for (let offset = 0; offset + envWin <= maxScanSamples; offset += envWin) {
    const e = computeRmsRange(
      samples,
      onsetSample + offset,
      onsetSample + offset + envWin,
    );
    if (e > peakEnv) {
      peakEnv = e;
      peakRelSample = offset;
    }
  }

  let decaySamples = maxScanSamples - peakRelSample;
  const decayThresh = peakEnv * 0.25; // ~ -12 dB
  if (peakEnv > 1e-6) {
    for (
      let offset = peakRelSample + envWin;
      offset + envWin <= maxScanSamples;
      offset += envWin
    ) {
      const e = computeRmsRange(
        samples,
        onsetSample + offset,
        onsetSample + offset + envWin,
      );
      if (e <= decayThresh) {
        decaySamples = offset - peakRelSample;
        break;
      }
    }
  }
  const decayTimeMs = (decaySamples / sampleRate) * 1000;
  const harmonicity = clamp(params.pitchConfidence, 0, 1);

  const features: TransientClassificationFeatures = {
    hfBurstRatio: Number(hfBurstRatio.toFixed(3)),
    preOnsetContinuity: Number(preOnsetContinuity.toFixed(3)),
    decayTimeMs: Number(decayTimeMs.toFixed(1)),
    spectralCentroidHz: Number(bodySpec.centroidHz.toFixed(1)),
    harmonicity: Number(harmonicity.toFixed(3)),
    attackJumpDb: Number(attackJumpDb.toFixed(2)),
  };

  // 1. Dead-string percussive ghost chuck: low pitch harmonicity + very short decay
  if (
    harmonicity < 0.5 &&
    decayTimeMs <= 95 &&
    params.contourArticulation === "picked"
  ) {
    const conf = clamp(
      0.65 + (0.5 - harmonicity) * 0.5 + (decayTimeMs < 65 ? 0.12 : 0),
      0.55,
      0.98,
    );
    return {
      articulationClass: "ghost_chuck",
      confidence: Number(conf.toFixed(3)),
      features,
    };
  }

  // 2. Palm mute: pitched note with damped decay (<= 140 ms) and dark muted centroid (< 950 Hz)
  if (
    params.contourArticulation === "picked" &&
    harmonicity >= 0.45 &&
    decayTimeMs <= 145 &&
    bodySpec.centroidHz < 1050 &&
    (params.endTimeSec - params.startTimeSec) < 0.28
  ) {
    const conf = clamp(
      0.64 + (145 - decayTimeMs) / 400 + (1050 - bodySpec.centroidHz) / 3000,
      0.58,
      0.96,
    );
    return {
      articulationClass: "palm_mute",
      confidence: Number(conf.toFixed(3)),
      features,
    };
  }

  // 3. Legato (hammer-on / pull-off): already segmented without pick onset OR smooth low-HF continuous transition
  const hasLegatoContour =
    params.contourArticulation === "hammer_on" ||
    params.contourArticulation === "pull_off";
  const hasLegatoAcoustics =
    preOnsetContinuity >= 0.48 &&
    attackJumpDb < 5.5 &&
    hfBurstRatio < 1.35;

  if (hasLegatoContour) {
    const conf = hasLegatoAcoustics ? 0.92 : 0.78;
    return {
      articulationClass: params.contourArticulation,
      confidence: Number(conf.toFixed(3)),
      features,
    };
  }

  if (
    hasLegatoAcoustics &&
    params.prevMidi !== null &&
    params.prevMidi !== undefined &&
    params.currentMidi !== null &&
    params.currentMidi !== undefined &&
    Math.abs(params.currentMidi - params.prevMidi) >= 1 &&
    Math.abs(params.currentMidi - params.prevMidi) <= 6
  ) {
    const inferred: DetailedArticulationClass =
      params.currentMidi > params.prevMidi ? "hammer_on" : "pull_off";
    return {
      articulationClass: inferred,
      confidence: 0.76,
      features,
    };
  }

  // 4. Default: picked note with crisp attack transient
  const pickConf = clamp(
    0.72 +
      (attackJumpDb > 8 ? 0.14 : 0.04) +
      (hfBurstRatio > 1.2 ? 0.08 : 0),
    0.6,
    0.98,
  );
  return {
    articulationClass: "picked",
    confidence: Number(pickConf.toFixed(3)),
    features,
  };
}
