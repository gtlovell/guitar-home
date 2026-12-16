/**
 * Pure TypeScript Local Guitar Riff Analyzer (M11: LOV-283).
 *
 * Extracts tempo / beat grid, tonal center / key, and bar-by-bar harmonic chord outline
 * from dry or wet electric guitar audio without any external API or React/Node dependencies.
 */

import { detectTempoMapFromPcm, generateRegularBeats } from "../audio/tempo-map";
import { createHannWindow, Radix2Fft } from "../dsp/fft";
import { synthesizeGuitarDiClip, type SynthNoteEvent } from "../dsp/guitar-synth";
import type { TempoBeat } from "../schema/lesson";
import { PITCH_CLASS_NAMES_SHARP, mod12 } from "../theory/chords";
import type {
  RiffAnalysisResult,
  RiffChordSegment,
  RiffProgressionBar,
} from "./types";

// Krumhansl-Schmuckler tonal hierarchy profiles (normalized weights per semitone from tonic)
const KS_MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
] as const;

const KS_MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
] as const;

// Dorian tonal profile (natural 6th > flat 6th — essential for funk & fusion vamps like Am7 -> D7)
const KS_DORIAN_PROFILE = [
  6.33, 2.4, 3.65, 5.38, 2.5, 3.55, 2.5, 4.85, 2.45, 4.15, 3.55, 2.8,
] as const;

const FLAT_KEY_ROOTS = new Set([1, 3, 5, 8, 10]); // Db, Eb, F, Ab, Bb
const PITCH_CLASS_NAMES_FLAT = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
] as const;

function noteNameForKey(pc: number, useFlats: boolean): string {
  const idx = mod12(pc);
  return useFlats ? PITCH_CLASS_NAMES_FLAT[idx]! : PITCH_CLASS_NAMES_SHARP[idx]!;
}

interface ChordTemplate {
  quality: RiffChordSegment["quality"];
  suffix: string;
  intervals: readonly number[];
  weights: readonly number[];
}

const CHORD_TEMPLATES: readonly ChordTemplate[] = [
  { quality: "major", suffix: "", intervals: [0, 4, 7], weights: [1.35, 1.05, 0.95] },
  { quality: "minor", suffix: "m", intervals: [0, 3, 7], weights: [1.35, 1.1, 0.95] },
  {
    quality: "dominant7",
    suffix: "7",
    intervals: [0, 4, 7, 10],
    weights: [1.25, 1.0, 0.85, 0.95],
  },
  {
    quality: "minor7",
    suffix: "m7",
    intervals: [0, 3, 7, 10],
    weights: [1.25, 1.05, 0.85, 0.95],
  },
  {
    quality: "major7",
    suffix: "maj7",
    intervals: [0, 4, 7, 11],
    weights: [1.25, 1.0, 0.85, 0.92],
  },
  { quality: "sus4", suffix: "sus4", intervals: [0, 5, 7], weights: [1.25, 1.0, 0.9] },
  { quality: "power", suffix: "5", intervals: [0, 7], weights: [1.3, 1.0] },
];

export interface RiffAnalyzeOptions {
  /** Optional user hint if they want to lock/override tempo during re-analysis. */
  bpmOverride?: number;
  /** Optional time signature override (defaults to 4/4). */
  timeSignature?: string;
}

export interface ChromaFrameSet {
  /** Total 12-bin chroma summed across the clip. */
  globalChroma: number[];
  /** Low-register (75..280 Hz) 12-bin chroma emphasizing bass/root motion. */
  bassChroma: number[];
  /** Per-frame 12-bin chroma snapshots with timestamp. */
  frames: Array<{
    timeSec: number;
    chroma: Float32Array;
    bassChroma: Float32Array;
    energy: number;
  }>;
}

function pearsonCorrelation(a: readonly number[], b: readonly number[]): number {
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < 12; i += 1) {
    meanA += a[i] ?? 0;
    meanB += b[i] ?? 0;
  }
  meanA /= 12;
  meanB /= 12;

  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < 12; i += 1) {
    const da = (a[i] ?? 0) - meanA;
    const db = (b[i] ?? 0) - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const denom = Math.sqrt(denA * denB);
  return denom > 1e-9 ? num / denom : 0;
}

function normalize12(vec: readonly number[]): number[] {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += vec[i] ?? 0;
  if (sum <= 1e-9) return Array.from({ length: 12 }, () => 0);
  return vec.map((v) => Number((v / sum).toFixed(5)));
}

/**
 * Computes harmonic 12-bin chroma frames (plus low-register bass chroma) from mono guitar PCM.
 */
export function extractGuitarChroma(
  mono: Float32Array,
  sampleRate: number,
): ChromaFrameSet {
  // ~5.4 Hz bin resolution across both 22.05 kHz and 44.1/48 kHz so low E2 (82.4 Hz) resolves cleanly
  const fftSize = sampleRate <= 24000 ? 4096 : 8192;
  const hopSize = fftSize >> 2;
  const fft = new Radix2Fft(fftSize);
  const window = createHannWindow(fftSize);
  const binCount = (fftSize >> 1) + 1;
  const binHz = sampleRate / fftSize;

  const minBin = Math.max(1, Math.floor(70 / binHz));
  const maxBin = Math.min(binCount - 1, Math.ceil(2600 / binHz));
  // Search window for lowest guitar fundamental (E2 82 Hz .. D4 294 Hz)
  const bassMaxBin = Math.min(maxBin, Math.ceil(295 / binHz));

  // Precompute pitch-class bin mapping with full +/- 50 cent coverage (zero low-register blind spots)
  const binPc = new Int8Array(binCount).fill(-1);
  const binWeight = new Float32Array(binCount);
  for (let k = minBin; k <= maxBin; k += 1) {
    const freq = k * binHz;
    const midiFloat = 69 + 12 * Math.log2(freq / 440);
    const nearestMidi = Math.round(midiFloat);
    const centsOff = Math.abs(midiFloat - nearestMidi) * 100;
    if (centsOff <= 50) {
      binPc[k] = mod12(nearestMidi);
      // Weight guitar fundamental & first harmonic band highest, taper upper harmonics
      const tuningWeight = Math.max(0.25, Math.cos(((centsOff / 55) * Math.PI) / 2));
      const regWeight =
        freq <= 440 ? 1.15 : freq <= 1100 ? 0.9 : 0.45;
      binWeight[k] = tuningWeight * regWeight;
    }
  }

  const globalChroma = new Array<number>(12).fill(0);
  const bassChroma = new Array<number>(12).fill(0);
  const frames: ChromaFrameSet["frames"] = [];

  const frameBuf = new Float32Array(fftSize);
  const real = new Float32Array(fftSize);
  const imag = new Float32Array(fftSize);
  const mag = new Float32Array(binCount);

  for (let start = 0; start < mono.length; start += hopSize) {
    let rmsSum = 0;
    for (let i = 0; i < fftSize; i += 1) {
      const s = start + i < mono.length ? (mono[start + i] ?? 0) : 0;
      frameBuf[i] = s;
      rmsSum += s * s;
    }
    const rms = Math.sqrt(rmsSum / fftSize);
    if (rms < 0.0025) {
      continue;
    }

    fft.computeMagnitudeSpectrum(frameBuf, window, real, imag, mag);

    const frameChroma = new Float32Array(12);
    const frameBass = new Float32Array(12);
    let energy = 0;

    for (let k = minBin; k <= maxBin; k += 1) {
      const pc = binPc[k] ?? -1;
      if (pc < 0) continue;
      // Harmonic-compressed magnitude reduces overtone leakage from dominant 3rd/5th harmonics
      const m = mag[k] ?? 0;
      const weighted = Math.pow(m, 1.35) * (binWeight[k] ?? 0);
      frameChroma[pc] = (frameChroma[pc] ?? 0) + weighted;
      energy += weighted;
    }

    // Lowest-fundamental-peak bass extraction: find the lowest strong spectral peak in E2..D4
    // so the chord's actual lowest bass string gets the bass gravity, not its 5th/octave above.
    let maxBassMag = 0;
    for (let k = minBin; k <= bassMaxBin; k += 1) {
      const m = mag[k] ?? 0;
      if (m > maxBassMag) maxBassMag = m;
    }
    if (maxBassMag > 1e-5) {
      const bassThresh = maxBassMag * 0.32;
      for (let k = Math.max(minBin, 2); k < bassMaxBin; k += 1) {
        const m = mag[k] ?? 0;
        if (
          m >= bassThresh &&
          m >= (mag[k - 1] ?? 0) &&
          m >= (mag[k + 1] ?? 0)
        ) {
          const pc = binPc[k] ?? -1;
          if (pc >= 0) {
            frameBass[pc] = (frameBass[pc] ?? 0) + Math.pow(m, 1.35);
            break;
          }
        }
      }
    }

    if (energy > 1e-8) {
      // Slightly attenuate dominant 5th overtone contribution (3*f0 lands +7 semitones)
      const cleaned = new Float32Array(12);
      for (let pc = 0; pc < 12; pc += 1) {
        const fifthSource = frameChroma[mod12(pc - 7)] ?? 0;
        const val = Math.max(0, (frameChroma[pc] ?? 0) - 0.14 * fifthSource);
        cleaned[pc] = val;
        globalChroma[pc] = (globalChroma[pc] ?? 0) + val;
        bassChroma[pc] = (bassChroma[pc] ?? 0) + (frameBass[pc] ?? 0);
      }

      frames.push({
        timeSec: (start + fftSize * 0.5) / sampleRate,
        chroma: cleaned,
        bassChroma: frameBass,
        energy,
      });
    }
  }

  return { globalChroma, bassChroma, frames };
}

/**
 * Estimates tonal center (root pitch class, major/minor/dorian/mixolydian mode, and confidence).
 */
export function estimateKeyFromChroma(
  globalChroma: readonly number[],
  bassChroma: readonly number[],
  firstBarChroma?: readonly number[],
  firstBarBassChroma?: readonly number[],
): {
  key: string;
  keyRoot: string;
  keyRootPitchClass: number;
  keyMode: RiffAnalysisResult["keyMode"];
  keyConfidence: number;
} {
  const normGlobal = normalize12(globalChroma);
  const normBass = normalize12(bassChroma);
  const normFirst = firstBarChroma ? normalize12(firstBarChroma) : normGlobal;
  const normFirstBass = firstBarBassChroma
    ? normalize12(firstBarBassChroma)
    : normBass;

  let bestScore = -Infinity;
  let secondScore = -Infinity;
  let bestRoot = 0;
  let bestMode: RiffAnalysisResult["keyMode"] = "minor";

  for (let root = 0; root < 12; root += 1) {
    const rotated = Array.from(
      { length: 12 },
      (_, idx) => normGlobal[mod12(root + idx)] ?? 0,
    );
    const rootBassStrength = normBass[root] ?? 0;
    const rootFirstBarBass = normFirstBass[root] ?? 0;
    const rootFirstBarStrength = normFirst[root] ?? 0;
    const fifthBassStrength = normBass[mod12(root + 7)] ?? 0;

    // Bass & bar-1 root gravity reliably resolves relative major/minor/dorian ties on guitar riffs
    const gravityBonus =
      1.1 * rootFirstBarBass +
      0.8 * rootBassStrength +
      0.3 * rootFirstBarStrength +
      0.08 * fifthBassStrength;

    const majCorr = pearsonCorrelation(rotated, KS_MAJOR_PROFILE) + gravityBonus;
    const minCorr = pearsonCorrelation(rotated, KS_MINOR_PROFILE) + gravityBonus;
    const dorCorr = pearsonCorrelation(rotated, KS_DORIAN_PROFILE) + gravityBonus;

    for (const [mode, score] of [
      ["major", majCorr],
      ["minor", minCorr],
      ["dorian", dorCorr],
    ] as const) {
      if (score > bestScore) {
        secondScore = bestScore;
        bestScore = score;
        bestRoot = root;
        bestMode = mode;
      } else if (score > secondScore) {
        secondScore = score;
      }
    }
  }

  // Refine Mixolydian color on major tonal centers
  let keyMode: RiffAnalysisResult["keyMode"] = bestMode;
  if (bestMode === "major") {
    const flat7 = normGlobal[mod12(bestRoot + 10)] ?? 0;
    const maj7 = normGlobal[mod12(bestRoot + 11)] ?? 0;
    if (flat7 > 0.06 && flat7 > maj7 * 1.6) {
      keyMode = "mixolydian";
    }
  }

  const useFlats =
    FLAT_KEY_ROOTS.has(bestRoot) &&
    !(bestRoot === 1 && (bestMode === "minor" || bestMode === "dorian"));
  const keyRoot = noteNameForKey(bestRoot, useFlats);
  const modeLabel =
    keyMode === "major"
      ? "major"
      : keyMode === "minor"
        ? "minor"
        : keyMode === "dorian"
          ? "Dorian"
          : "Mixolydian";

  const margin = Math.max(0, bestScore - Math.max(-1, secondScore));
  const rawConf = Math.max(0.25, Math.min(0.99, 0.52 + bestScore * 0.35 + margin * 0.9));

  return {
    key: `${keyRoot} ${modeLabel}`,
    keyRoot,
    keyRootPitchClass: bestRoot,
    keyMode,
    keyConfidence: Number(rawConf.toFixed(3)),
  };
}

function getDiatonicScalePitchClasses(
  rootPc: number,
  mode: RiffAnalysisResult["keyMode"],
): Set<number> {
  const intervals =
    mode === "major"
      ? [0, 2, 4, 5, 7, 9, 11]
      : mode === "dorian"
        ? [0, 2, 3, 5, 7, 9, 10]
        : mode === "mixolydian"
          ? [0, 2, 4, 5, 7, 9, 10]
          : [0, 2, 3, 5, 7, 8, 10];
  return new Set(intervals.map((iv) => mod12(rootPc + iv)));
}

function matchChordForChroma(
  segChroma: readonly number[],
  segBass: readonly number[],
  keyRootPc: number,
  keyMode: RiffAnalysisResult["keyMode"],
  useFlats: boolean,
): {
  symbol: string;
  rootPitchClass: number;
  quality: RiffChordSegment["quality"];
  confidence: number;
} {
  const norm = normalize12(segChroma);
  const normBass = normalize12(segBass);
  const diatonic = getDiatonicScalePitchClasses(keyRootPc, keyMode);

  let bestScore = -Infinity;
  let secondScore = -Infinity;
  let bestRoot = keyRootPc;
  let bestTemplate = CHORD_TEMPLATES[keyMode === "major" || keyMode === "mixolydian" ? 0 : 1]!;

  for (let root = 0; root < 12; root += 1) {
    const bassHit = normBass[root] ?? 0;
    const isTonic = root === keyRootPc;

    for (const tpl of CHORD_TEMPLATES) {
      const chordPcs = new Set(tpl.intervals.map((iv) => mod12(root + iv)));
      let inChordEnergy = 0;
      let weightSum = 0;
      let diatonicMatches = 0;

      for (let i = 0; i < tpl.intervals.length; i += 1) {
        const pc = mod12(root + (tpl.intervals[i] ?? 0));
        const w = tpl.weights[i] ?? 1;
        inChordEnergy += (norm[pc] ?? 0) * w;
        weightSum += w;
        if (diatonic.has(pc)) diatonicMatches += 1;
      }

      let outChordEnergy = 0;
      for (let pc = 0; pc < 12; pc += 1) {
        if (!chordPcs.has(pc)) {
          outChordEnergy += norm[pc] ?? 0;
        }
      }

      const fitRatio = inChordEnergy / Math.max(0.5, weightSum * 0.34);
      const diatonicBonus = (diatonicMatches / tpl.intervals.length) * 0.16;
      const bassBonus = bassHit * 0.38;
      // Favor simpler triads/7ths over power chords unless 3rd is truly absent
      const qualityPrior =
        tpl.quality === "power"
          ? -0.09
          : tpl.quality === "sus4"
            ? -0.05
            : tpl.quality === "major" || tpl.quality === "minor"
              ? 0.04
              : 0.025;
      const tonicTieBreak = isTonic ? 0.03 : 0;

      const score =
        fitRatio -
        outChordEnergy * 0.52 +
        diatonicBonus +
        bassBonus +
        qualityPrior +
        tonicTieBreak;

      if (score > bestScore) {
        secondScore = bestScore;
        bestScore = score;
        bestRoot = root;
        bestTemplate = tpl;
      } else if (score > secondScore) {
        secondScore = score;
      }
    }
  }

  const rootName = noteNameForKey(bestRoot, useFlats);
  const margin = Math.max(0, bestScore - Math.max(-1, secondScore));
  const confidence = Math.max(0.3, Math.min(0.98, 0.55 + margin * 1.4));

  return {
    symbol: `${rootName}${bestTemplate.suffix}`,
    rootPitchClass: bestRoot,
    quality: bestTemplate.quality,
    confidence: Number(confidence.toFixed(3)),
  };
}

/**
 * Analyzes a mono guitar riff PCM buffer locally to extract:
 * - Tempo (BPM) & bar-snapped beat grid
 * - Tonal center / Key & Mode
 * - Bar-by-bar harmonic chord outline
 */
export function analyzeGuitarRiffPcm(
  mono: Float32Array,
  sampleRate: number,
  options?: RiffAnalyzeOptions,
): RiffAnalysisResult {
  if (mono.length === 0 || sampleRate <= 0) {
    throw new Error("analyzeGuitarRiffPcm requires non-empty audio and positive sampleRate");
  }

  const durationSec = Math.max(0.25, mono.length / sampleRate);
  const timeSignature = options?.timeSignature ?? "4/4";
  const beatsPerBar = Math.max(
    2,
    Math.min(12, Number(timeSignature.split("/")[0]) || 4),
  );

  // 1. Tempo & Beat Grid
  const rawTempo = detectTempoMapFromPcm(mono, sampleRate);
  let bpm = options?.bpmOverride
    ? Math.max(40, Math.min(240, options.bpmOverride))
    : rawTempo.bpmEstimate;

  // Normalize octave ambiguities into comfortable guitar groove range (72..164 BPM)
  if (!options?.bpmOverride) {
    while (bpm < 72 && bpm * 2 <= 168) bpm *= 2;
    while (bpm > 168 && bpm / 2 >= 68) bpm /= 2;
  }
  bpm = Number(bpm.toFixed(2));

  const firstDownbeat =
    rawTempo.beats.find((b) => b.beat === 1)?.time ?? rawTempo.beats[0]?.time ?? 0;
  const beatDur = 60 / bpm;
  const barDurationSec = beatDur * beatsPerBar;
  const downbeatOffsetSec = Number(
    Math.max(0, firstDownbeat % beatDur < 0.015 ? firstDownbeat % beatDur : firstDownbeat).toFixed(4),
  );

  let beats: TempoBeat[] = options?.bpmOverride
    ? generateRegularBeats({
        bpm,
        timeSignature,
        durationSeconds: durationSec,
        downbeatOffsetSeconds: downbeatOffsetSec,
      })
    : rawTempo.beats;

  if (beats.length < beatsPerBar) {
    beats = generateRegularBeats({
      bpm,
      timeSignature,
      durationSeconds: durationSec,
      downbeatOffsetSeconds: downbeatOffsetSec,
    });
  }

  // Estimate BPM stability confidence from inter-beat interval consistency
  let bpmConfidence = 0.72;
  if (beats.length >= 4) {
    const diffs: number[] = [];
    for (let i = 1; i < beats.length; i += 1) {
      const dt = (beats[i]?.time ?? 0) - (beats[i - 1]?.time ?? 0);
      if (dt > 0.15 && dt < 2.0) diffs.push(dt);
    }
    if (diffs.length >= 2) {
      const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      const variance =
        diffs.reduce((acc, d) => acc + (d - mean) * (d - mean), 0) / diffs.length;
      const cv = Math.sqrt(variance) / Math.max(0.05, mean);
      bpmConfidence = Number(Math.max(0.35, Math.min(0.98, 1 - cv * 2.5)).toFixed(3));
    }
  }

  const barCount = Math.max(
    1,
    Math.round((durationSec - downbeatOffsetSec) / barDurationSec),
  );

  // 2. Chroma & Key Detection
  const chromaSet = extractGuitarChroma(mono, sampleRate);
  const firstBarEnd = downbeatOffsetSec + barDurationSec;
  const firstBarChroma = new Array<number>(12).fill(0);
  const firstBarBassChroma = new Array<number>(12).fill(0);
  for (const frame of chromaSet.frames) {
    if (frame.timeSec >= downbeatOffsetSec && frame.timeSec <= firstBarEnd) {
      for (let pc = 0; pc < 12; pc += 1) {
        firstBarChroma[pc] = (firstBarChroma[pc] ?? 0) + (frame.chroma[pc] ?? 0);
        firstBarBassChroma[pc] =
          (firstBarBassChroma[pc] ?? 0) + (frame.bassChroma[pc] ?? 0);
      }
    }
  }
  const hasFirstBar = firstBarChroma.some((v) => v > 0);
  const hasFirstBarBass = firstBarBassChroma.some((v) => v > 0);
  const keyEst = estimateKeyFromChroma(
    chromaSet.globalChroma,
    chromaSet.bassChroma,
    hasFirstBar ? firstBarChroma : undefined,
    hasFirstBarBass ? firstBarBassChroma : undefined,
  );
  const useFlats =
    FLAT_KEY_ROOTS.has(keyEst.keyRootPitchClass) &&
    !(keyEst.keyRootPitchClass === 1 && keyEst.keyMode === "minor");

  // 3. Bar-by-bar Chord Outline
  const chords: RiffChordSegment[] = [];
  for (let barIdx = 0; barIdx < barCount; barIdx += 1) {
    const startSec = downbeatOffsetSec + barIdx * barDurationSec;
    const endSec = Math.min(durationSec, startSec + barDurationSec);
    if (endSec - startSec < 0.15 && barIdx > 0) break;

    const segChroma = new Array<number>(12).fill(0);
    const segBass = new Array<number>(12).fill(0);
    let count = 0;
    for (const frame of chromaSet.frames) {
      if (frame.timeSec >= startSec - 0.04 && frame.timeSec <= endSec + 0.04) {
        for (let pc = 0; pc < 12; pc += 1) {
          segChroma[pc] = (segChroma[pc] ?? 0) + (frame.chroma[pc] ?? 0);
          segBass[pc] = (segBass[pc] ?? 0) + (frame.bassChroma[pc] ?? 0);
        }
        count += 1;
      }
    }

    const matched =
      count > 0
        ? matchChordForChroma(
            segChroma,
            segBass,
            keyEst.keyRootPitchClass,
            keyEst.keyMode,
            useFlats,
          )
        : {
            symbol:
              keyEst.keyMode === "minor" || keyEst.keyMode === "dorian"
                ? `${keyEst.keyRoot}m`
                : keyEst.keyRoot,
            rootPitchClass: keyEst.keyRootPitchClass,
            quality:
              keyEst.keyMode === "minor" || keyEst.keyMode === "dorian"
                ? ("minor" as const)
                : ("major" as const),
            confidence: 0.4,
          };

    chords.push({
      bar: barIdx + 1,
      startBeat: barIdx * beatsPerBar,
      durationBeats: beatsPerBar,
      startSec: Number(startSec.toFixed(4)),
      endSec: Number(endSec.toFixed(4)),
      symbol: matched.symbol,
      rootPitchClass: matched.rootPitchClass,
      quality: matched.quality,
      confidence: matched.confidence,
    });
  }

  if (chords.length === 0) {
    chords.push({
      bar: 1,
      startBeat: 0,
      durationBeats: beatsPerBar,
      startSec: 0,
      endSec: Number(durationSec.toFixed(4)),
      symbol:
        keyEst.keyMode === "minor" || keyEst.keyMode === "dorian"
          ? `${keyEst.keyRoot}m`
          : keyEst.keyRoot,
      rootPitchClass: keyEst.keyRootPitchClass,
      quality:
        keyEst.keyMode === "minor" || keyEst.keyMode === "dorian" ? "minor" : "major",
      confidence: 0.5,
    });
  }

  const progressionBars: RiffProgressionBar[] = chords.map((c) => ({
    chords: [{ symbol: c.symbol, beats: c.durationBeats }],
  }));

  const chordProgressionSummary = chords.map((c) => c.symbol).join(" | ");

  return {
    bpm,
    bpmConfidence,
    timeSignature,
    beatsPerBar,
    downbeatOffsetSec,
    barDurationSec: Number(barDurationSec.toFixed(4)),
    barCount: chords.length,
    durationSec: Number(durationSec.toFixed(4)),
    sampleRate,
    beats,
    key: keyEst.key,
    keyRoot: keyEst.keyRoot,
    keyRootPitchClass: keyEst.keyRootPitchClass,
    keyMode: keyEst.keyMode,
    keyConfidence: keyEst.keyConfidence,
    chromaProfile: normalize12(chromaSet.globalChroma),
    chords,
    chordProgressionSummary,
    progressionBars,
  };
}

/**
 * Formats a copy-ready Suno style/arrangement prompt using the riff's locally
 * analyzed tempo, key, and bar-by-bar chord outline for resilient manual export workflow.
 */
export function buildSunoPromptFromRiffAnalysis(
  analysis: RiffAnalysisResult,
  stylePrompt: string,
): string {
  const cleanStyle = stylePrompt.trim() || "tight funk pocket, crisp drums and groovy bass";
  return [
    `Instrumental backing track only (NO lead guitar, NO vocals).`,
    `Style: ${cleanStyle}.`,
    `Tempo: ${Math.round(analysis.bpm)} BPM in ${analysis.timeSignature}.`,
    `Key: ${analysis.key}.`,
    `Chord progression (${analysis.barCount} bars): ${analysis.chordProgressionSummary}.`,
    `Keep rock-solid beat 1 downbeat and clean separated drums, bass, and subtle electric piano.`,
  ].join(" ");
}

// ---------------------------------------------------------------------------
// Built-in Deterministic Demo Guitar Riff Presets (for zero-hardware UX & tests)
// ---------------------------------------------------------------------------

export type DemoRiffPresetId =
  | "am_funk_104"
  | "dm_fusion_112"
  | "g_rock_120";

export interface DemoRiffPresetSpec {
  id: DemoRiffPresetId;
  title: string;
  expectedBpm: number;
  expectedKeyRootPc: number;
  expectedKeyMode: "major" | "minor" | "dorian";
  expectedChords: readonly string[];
  bars: number;
  description: string;
}

export const DEMO_RIFF_PRESETS: readonly DemoRiffPresetSpec[] = [
  {
    id: "am_funk_104",
    title: "A Minor Funk Pocket Riff (104 BPM)",
    expectedBpm: 104,
    expectedKeyRootPc: 9, // A
    expectedKeyMode: "dorian",
    expectedChords: ["Am7", "Am7", "D7", "D7"],
    bars: 4,
    description: "4-bar syncopated Am7 -> D7 funk guitar groove with tight 16th-note scratches.",
  },
  {
    id: "dm_fusion_112",
    title: "D Minor Fusion Groove Riff (112 BPM)",
    expectedBpm: 112,
    expectedKeyRootPc: 2, // D
    expectedKeyMode: "minor",
    expectedChords: ["Dm7", "Gm7", "C7", "Dm7"],
    bars: 4,
    description: "4-bar modern fusion guitar vamp over Dm7 - Gm7 - C7 - Dm7.",
  },
  {
    id: "g_rock_120",
    title: "G Major Singing Rock Riff (120 BPM)",
    expectedBpm: 120,
    expectedKeyRootPc: 7, // G
    expectedKeyMode: "major",
    expectedChords: ["G", "D", "Em", "C"],
    bars: 4,
    description: "4-bar classic I-V-vi-IV rock rhythm & riff in G major at 120 BPM.",
  },
] as const;

/**
 * Synthesizes a realistic electric guitar riff clip (chordal stabs + melodic riff notes)
 * at an exact tempo, key, and chord outline for testing and built-in Studio demos.
 */
export function synthesizeDemoGuitarRiffPcm(
  presetId: DemoRiffPresetId,
  options?: { sampleRate?: number; bars?: number; leadInSec?: number },
): {
  samples: Float32Array;
  sampleRate: number;
  preset: DemoRiffPresetSpec;
  durationSec: number;
} {
  const preset =
    DEMO_RIFF_PRESETS.find((p) => p.id === presetId) ?? DEMO_RIFF_PRESETS[0]!;
  const sampleRate = options?.sampleRate ?? 44100;
  const bars = options?.bars ?? preset.bars;
  const leadInSec = Math.max(0, options?.leadInSec ?? 0);
  const beatSec = 60 / preset.expectedBpm;
  const durationSec = leadInSec + bars * 4 * beatSec;

  const events: SynthNoteEvent[] = [];

  const addChordStab = (
    startBeat: number,
    durBeats: number,
    midiNotes: readonly number[],
    gain = 0.24,
  ) => {
    const startSec = leadInSec + startBeat * beatSec;
    const duration = Math.max(0.06, durBeats * beatSec);
    for (let i = 0; i < midiNotes.length; i += 1) {
      events.push({
        startSec: startSec + i * 0.004,
        durationSec: duration,
        midi: midiNotes[i]!,
        gain: i === 0 ? gain * 1.2 : gain,
        picked: true,
      });
    }
  };

  const addNote = (
    startBeat: number,
    durBeats: number,
    midi: number,
    gain = 0.34,
  ) => {
    events.push({
      startSec: leadInSec + startBeat * beatSec,
      durationSec: Math.max(0.06, durBeats * beatSec),
      midi,
      gain,
      picked: true,
    });
  };

  for (let bar = 0; bar < bars; bar += 1) {
    const baseBeat = bar * 4;
    if (preset.id === "am_funk_104") {
      // Bars 0,1 = Am7 (A2=45, E3=52, G3=55, C4=60, E4=64); Bars 2,3 = D7 (D3=50, A3=57, C4=60, F#4=66)
      const isD = bar % 4 >= 2;
      const chord = isD ? [50, 57, 60, 66] : [45, 52, 55, 60, 64];
      const root = isD ? 50 : 45;
      // Strong beat-1 anchor + funky 2, 3, 4 groove hits
      addChordStab(baseBeat + 0, 0.45, chord, 0.23);
      addNote(baseBeat + 0.75, 0.22, root + 12, 0.28);
      addChordStab(baseBeat + 1.0, 0.35, chord, 0.22);
      addNote(baseBeat + 1.5, 0.35, isD ? 62 : 67, 0.26);
      addChordStab(baseBeat + 2.0, 0.45, chord, 0.23);
      addNote(baseBeat + 2.75, 0.22, isD ? 66 : 64, 0.26);
      addChordStab(baseBeat + 3.0, 0.38, chord, 0.22);
      addNote(baseBeat + 3.5, 0.35, isD ? 60 : 60, 0.28);
    } else if (preset.id === "dm_fusion_112") {
      // Dm7 -> Gm7 -> C7 -> Dm7
      const voicings: readonly (readonly number[])[] = [
        [50, 57, 60, 65], // Dm7 (D3, A3, C4, F4)
        [43, 50, 53, 58], // Gm7 (G2, D3, F3, Bb3)
        [48, 55, 58, 64], // C7  (C3, G3, Bb3, E4)
        [50, 57, 60, 65], // Dm7
      ];
      const chord = voicings[bar % 4]!;
      addChordStab(baseBeat + 0, 0.85, chord, 0.24);
      addNote(baseBeat + 1.0, 0.45, chord[2]! + 12, 0.28);
      addChordStab(baseBeat + 2.0, 0.75, chord, 0.22);
      addNote(baseBeat + 3.0, 0.45, chord[1]! + 12, 0.28);
      addNote(baseBeat + 3.5, 0.4, chord[3]!, 0.26);
    } else {
      // G -> D -> Em -> C at 120 BPM
      const voicings: readonly (readonly number[])[] = [
        [43, 50, 55, 59, 62], // G
        [50, 57, 62, 66], // D
        [40, 47, 52, 55, 59], // Em
        [48, 55, 60, 64], // C
      ];
      const chord = voicings[bar % 4]!;
      addChordStab(baseBeat + 0, 0.85, chord, 0.23);
      addChordStab(baseBeat + 1.0, 0.75, chord, 0.2);
      addChordStab(baseBeat + 2.0, 0.85, chord, 0.22);
      addChordStab(baseBeat + 3.0, 0.75, chord, 0.21);
    }
  }

  const samples = synthesizeGuitarDiClip(
    {
      sampleRate,
      durationSec,
      noiseFloorAmplitude: 0.0003,
      seed: 0x4d3131 + preset.expectedBpm,
    },
    events,
  );

  return {
    samples,
    sampleRate,
    preset,
    durationSec,
  };
}
