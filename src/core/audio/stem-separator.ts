import { createHannWindow, Radix2Fft } from "../dsp/fft";
import type { Stem } from "../schema/entities";

export const STEM_KINDS = [
  "guitar",
  "bass",
  "drums",
  "vocals",
  "piano",
  "other",
] as const;

export type StemKind = (typeof STEM_KINDS)[number];
export type StemSeparationModel = "htdemucs_6s" | "bs-roformer";

export interface StemMixChannelState {
  gain: number; // 0..1.5 linear gain
  muted: boolean;
  solo: boolean;
}

export type StemMixStateMap = Record<StemKind, StemMixChannelState>;

export interface SeparatedStemBuffer {
  kind: StemKind;
  channels: Float32Array[];
  sampleRate: number;
  frameCount: number;
}

export interface StemAlignmentReport {
  aligned: boolean;
  expectedFrames: number;
  expectedSampleRate: number;
  maxFrameDrift: number;
  mismatchedKinds: StemKind[];
}

export function createDefaultStemMix(): StemMixStateMap {
  return {
    guitar: { gain: 1, muted: false, solo: false },
    bass: { gain: 1, muted: false, solo: false },
    drums: { gain: 1, muted: false, solo: false },
    vocals: { gain: 1, muted: false, solo: false },
    piano: { gain: 1, muted: false, solo: false },
    other: { gain: 1, muted: false, solo: false },
  };
}

export function applyMuteGuitarPreset(current?: StemMixStateMap): StemMixStateMap {
  const base = current ? cloneMix(current) : createDefaultStemMix();
  for (const kind of STEM_KINDS) {
    base[kind].solo = false;
    base[kind].muted = kind === "guitar";
  }
  return base;
}

export function applySoloGuitarPreset(current?: StemMixStateMap): StemMixStateMap {
  const base = current ? cloneMix(current) : createDefaultStemMix();
  for (const kind of STEM_KINDS) {
    base[kind].muted = false;
    base[kind].solo = kind === "guitar";
  }
  return base;
}

function cloneMix(mix: StemMixStateMap): StemMixStateMap {
  return {
    guitar: { ...mix.guitar },
    bass: { ...mix.bass },
    drums: { ...mix.drums },
    vocals: { ...mix.vocals },
    piano: { ...mix.piano },
    other: { ...mix.other },
  };
}

/**
 * Verifies that every stem matches the reference frame count and sample rate with zero drift.
 */
export function verifyStemsSampleAligned(
  stems: readonly Pick<SeparatedStemBuffer, "kind" | "frameCount" | "sampleRate">[],
  expectedFrames: number,
  expectedSampleRate: number,
): StemAlignmentReport {
  let maxFrameDrift = 0;
  const mismatchedKinds: StemKind[] = [];

  for (const stem of stems) {
    const drift = Math.abs(stem.frameCount - expectedFrames);
    if (drift > maxFrameDrift) maxFrameDrift = drift;
    if (drift !== 0 || stem.sampleRate !== expectedSampleRate) {
      mismatchedKinds.push(stem.kind);
    }
  }

  return {
    aligned: mismatchedKinds.length === 0 && stems.length > 0,
    expectedFrames,
    expectedSampleRate,
    maxFrameDrift,
    mismatchedKinds,
  };
}

/**
 * Pads or trims PCM channels to an exact frame length so multi-stem tracks stay sample-locked.
 */
export function enforceExactStemFrameCount(
  channels: readonly Float32Array[],
  targetFrames: number,
): Float32Array[] {
  return channels.map((ch) => {
    if (ch.length === targetFrames) {
      return new Float32Array(ch);
    }
    const out = new Float32Array(targetFrames);
    const copyLen = Math.min(ch.length, targetFrames);
    out.set(ch.subarray(0, copyLen), 0);
    return out;
  });
}

function gaussBand(freqHz: number, centerHz: number, widthHz: number): number {
  const z = (freqHz - centerHz) / Math.max(1, widthHz);
  return Math.exp(-0.5 * z * z);
}

function buildZeroPhaseSixStemMasks(
  fftSize: number,
  sampleRate: number,
): Record<StemKind, Float32Array> {
  const binCount = fftSize / 2 + 1;
  const raw: Record<StemKind, Float32Array> = {
    guitar: new Float32Array(binCount),
    bass: new Float32Array(binCount),
    drums: new Float32Array(binCount),
    vocals: new Float32Array(binCount),
    piano: new Float32Array(binCount),
    other: new Float32Array(binCount),
  };

  const binHz = sampleRate / fftSize;

  for (let k = 0; k < binCount; k += 1) {
    const f = k * binHz;
    const wBass = Math.max(1e-4, 1 / (1 + Math.exp((f - 185) / 35)));
    const wDrums = Math.max(
      1e-4,
      0.55 * gaussBand(f, 85, 45) +
        0.35 * gaussBand(f, 240, 90) +
        1 / (1 + Math.exp(-(f - 6200) / 700)),
    );
    const wGuitar = Math.max(
      1e-4,
      1.15 * gaussBand(f, 720, 620) + 0.65 * gaussBand(f, 2100, 850),
    );
    const wVocals = Math.max(
      1e-4,
      0.75 * gaussBand(f, 1850, 900) + 0.35 * gaussBand(f, 3400, 800),
    );
    const wPiano = Math.max(
      1e-4,
      0.55 * gaussBand(f, 460, 320) + 0.45 * gaussBand(f, 1250, 520),
    );
    const wOther = Math.max(1e-4, 0.25 * gaussBand(f, 4600, 1400) + 0.08);

    const total = wBass + wDrums + wGuitar + wVocals + wPiano + wOther;
    raw.bass[k] = wBass / total;
    raw.drums[k] = wDrums / total;
    raw.guitar[k] = wGuitar / total;
    raw.vocals[k] = wVocals / total;
    raw.piano[k] = wPiano / total;
    raw.other[k] = wOther / total;
  }

  return raw;
}

/**
 * Pure TypeScript zero-phase overlap-add STFT 6-stem fallback separator.
 *
 * Uses symmetric real-valued masks that sum strictly to 1.0 at every frequency bin,
 * guaranteeing:
 * 1) Exact source frame count (zero sample drift across stems).
 * 2) Zero phase shift between stems.
 * 3) Exact additive reconstruction when all 6 stems are summed at unity gain.
 */
export function separateStemsZeroPhasePcm(
  channels: readonly Float32Array[],
  sampleRate: number,
): Record<StemKind, SeparatedStemBuffer> {
  const numChannels = channels.length;
  const firstChannel = channels[0];
  if (numChannels === 0 || !firstChannel) {
    throw new Error("separateStemsZeroPhasePcm requires at least one audio channel");
  }
  const frameCount = firstChannel.length;

  const fftSize = 2048;
  const hopSize = 512;
  const fft = new Radix2Fft(fftSize);
  const window = createHannWindow(fftSize);
  const masks = buildZeroPhaseSixStemMasks(fftSize, sampleRate);

  const outputs: Record<StemKind, Float32Array[]> = {
    guitar: Array.from({ length: numChannels }, () => new Float32Array(frameCount)),
    bass: Array.from({ length: numChannels }, () => new Float32Array(frameCount)),
    drums: Array.from({ length: numChannels }, () => new Float32Array(frameCount)),
    vocals: Array.from({ length: numChannels }, () => new Float32Array(frameCount)),
    piano: Array.from({ length: numChannels }, () => new Float32Array(frameCount)),
    other: Array.from({ length: numChannels }, () => new Float32Array(frameCount)),
  };

  const norm = new Float32Array(frameCount);
  const baseReal = new Float32Array(fftSize);
  const baseImag = new Float32Array(fftSize);
  const stemReal = new Float32Array(fftSize);
  const stemImag = new Float32Array(fftSize);
  const half = fftSize / 2;

  // Pad windowing across boundaries so beginning and end frames reconstruct accurately
  for (let start = -fftSize + hopSize; start < frameCount; start += hopSize) {
    for (let i = 0; i < fftSize; i += 1) {
      const idx = start + i;
      if (idx >= 0 && idx < frameCount) {
        const w = window[i] ?? 0;
        norm[idx] = (norm[idx] ?? 0) + w * w;
      }
    }
  }

  for (let ch = 0; ch < numChannels; ch += 1) {
    const src = channels[ch];
    if (!src) continue;

    for (let start = -fftSize + hopSize; start < frameCount; start += hopSize) {
      for (let i = 0; i < fftSize; i += 1) {
        const idx = start + i;
        const sample = idx >= 0 && idx < frameCount ? (src[idx] ?? 0) : 0;
        baseReal[i] = sample * (window[i] ?? 0);
        baseImag[i] = 0;
      }

      fft.forward(baseReal, baseImag);

      for (const kind of STEM_KINDS) {
        const mask = masks[kind];
        // DC and Nyquist bins
        stemReal[0] = (baseReal[0] ?? 0) * (mask[0] ?? 0);
        stemImag[0] = (baseImag[0] ?? 0) * (mask[0] ?? 0);
        stemReal[half] = (baseReal[half] ?? 0) * (mask[half] ?? 0);
        stemImag[half] = (baseImag[half] ?? 0) * (mask[half] ?? 0);

        // Hermitian-symmetric positive & negative frequencies
        for (let k = 1; k < half; k += 1) {
          const m = mask[k] ?? 0;
          const mirror = fftSize - k;
          stemReal[k] = (baseReal[k] ?? 0) * m;
          stemImag[k] = (baseImag[k] ?? 0) * m;
          stemReal[mirror] = (baseReal[mirror] ?? 0) * m;
          stemImag[mirror] = (baseImag[mirror] ?? 0) * m;
        }

        fft.inverse(stemReal, stemImag);

        const targetCh = outputs[kind][ch];
        if (!targetCh) continue;
        for (let i = 0; i < fftSize; i += 1) {
          const idx = start + i;
          if (idx >= 0 && idx < frameCount) {
            targetCh[idx] =
              (targetCh[idx] ?? 0) + (stemReal[i] ?? 0) * (window[i] ?? 0);
          }
        }
      }
    }

    // Normalize overlap-add gain
    for (const kind of STEM_KINDS) {
      const targetCh = outputs[kind][ch];
      if (!targetCh) continue;
      for (let i = 0; i < frameCount; i += 1) {
        const denom = norm[i] ?? 0;
        if (denom > 1e-6) {
          targetCh[i] = (targetCh[i] ?? 0) / denom;
        }
      }
    }
  }

  return {
    guitar: { kind: "guitar", channels: outputs.guitar, sampleRate, frameCount },
    bass: { kind: "bass", channels: outputs.bass, sampleRate, frameCount },
    drums: { kind: "drums", channels: outputs.drums, sampleRate, frameCount },
    vocals: { kind: "vocals", channels: outputs.vocals, sampleRate, frameCount },
    piano: { kind: "piano", channels: outputs.piano, sampleRate, frameCount },
    other: { kind: "other", channels: outputs.other, sampleRate, frameCount },
  };
}

/**
 * Sorts saved Stem records in canonical studio console order (guitar first for practice!).
 */
export function sortStemsCanonical(stems: readonly Stem[]): Stem[] {
  const order = new Map<string, number>(
    STEM_KINDS.map((kind, idx) => [kind, idx]),
  );
  return [...stems].sort(
    (a, b) => (order.get(a.kind) ?? 99) - (order.get(b.kind) ?? 99),
  );
}
