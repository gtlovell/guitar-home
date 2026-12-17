/**
 * Clean-DI Polyphonic Electric Guitar Chord Detector (M12 / LOV-289).
 * Uses high-resolution FFT harmonic-comb salience + 12-bin chroma + bass-note tracking
 * with strict confidence gating and overdrive/clipping rejection so distorted tones
 * never produce false chord reads.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { createHannWindow, Radix2Fft } from "../dsp/fft";
import { DEFAULT_NOISE_GATE_DB, linearToDbfs } from "../dsp/pitch-mpm";
import {
  mod12,
  parseChordSymbol,
  pitchClassToName,
  type ParsedChord,
} from "../theory/chords";

export type ChordGateReason =
  | "none"
  | "below_noise_gate"
  | "distortion_detected"
  | "insufficient_polyphony"
  | "low_confidence";

export interface PolyphonicChordCandidateScore {
  symbol: string;
  score: number;
  chordToneCoverage: number;
  bassMatched: boolean;
}

export interface PolyphonicChordDetection {
  /** Top recognized chord symbol, or null when strictly confidence-gated. */
  detectedSymbol: string | null;
  /** Raw best candidate symbol prior to gating (for diagnostic display). */
  bestCandidateSymbol: string | null;
  /** Calibrated confidence in [0, 1]. */
  confidence: number;
  /** True when the detection was suppressed due to noise gate, distortion, or low confidence. */
  gated: boolean;
  gateReason: ChordGateReason;
  /** 12-bin normalized pitch-class chroma (C=0 .. B=11). */
  chroma: number[];
  /** Active MIDI pitches detected in the voicing (low-to-high). */
  detectedMidis: number[];
  /** Detected lowest prominent bass MIDI pitch (critical for slash chords). */
  detectedBassMidi: number | null;
  /** Detected bass pitch class (0..11), or null. */
  detectedBassPitchClass: number | null;
  /** Clean-DI health diagnostics. */
  signalHealth: {
    rmsDb: number;
    crestFactor: number;
    clippingRatio: number;
    highBandRatio: number;
    isCleanDi: boolean;
  };
  /** Top ranked candidate scores for inspection/debugging. */
  topCandidates: PolyphonicChordCandidateScore[];
}

export interface PolyphonicChordEvent extends PolyphonicChordDetection {
  id: string;
  startTimeSec: number;
  endTimeSec: number;
}

export interface PolyphonicChordOptions {
  sampleRate: number;
  /** Minimum RMS dBFS to consider window voiced. Default -46 dBFS. */
  noiseGateDb?: number;
  /** Strict minimum confidence threshold [0..1]. Default 0.60. */
  minConfidence?: number;
  /** Optional explicit candidate symbols (e.g. target fusion voicings + distractors). */
  candidateSymbols?: readonly string[];
  /** Skip initial strum transient in ms. Default 25 ms. */
  transientSkipMs?: number;
}

const DEFAULT_FUSION_VOCABULARY_TEMPLATES: readonly string[] = [
  // Standard & fusion roots across all 12 pitch classes (built lazily)
  "maj7#11",
  "m9",
  "13",
  "9sus4",
  "7sus4",
  "sus4",
  "maj7",
  "maj9",
  "m7",
  "7",
  "9",
  "m11",
  "m7b5",
  "7#9",
  "6/9",
  "",
  "m",
];

const COMMON_SLASH_CHORDS: readonly string[] = [
  "Fmaj7/G",
  "G/A",
  "D/F#",
  "Cadd9/E",
  "C/E",
  "G/B",
  "Am7/G",
  "Dm7/G",
  "Em7/A",
  "Cmaj7/G",
  "F/G",
  "Bb/C",
  "Eb/F",
  "Ab/Bb",
  "A/B",
  "E/G#",
  "Dmaj7/A",
  "Gmaj7/D",
];

let cachedDefaultParsedChords: ParsedChord[] | null = null;

function getDefaultTemplateChords(): ParsedChord[] {
  if (cachedDefaultParsedChords) return cachedDefaultParsedChords;
  const list: ParsedChord[] = [];
  for (let pc = 0; pc < 12; pc += 1) {
    const rootName = pitchClassToName(pc, pc === 1 || pc === 3 || pc === 8 || pc === 10);
    for (const suffix of DEFAULT_FUSION_VOCABULARY_TEMPLATES) {
      try {
        list.push(parseChordSymbol(`${rootName}${suffix}`));
      } catch {
        // Ignore malformed
      }
    }
  }
  for (const slash of COMMON_SLASH_CHORDS) {
    try {
      list.push(parseChordSymbol(slash));
    } catch {
      // Ignore
    }
  }
  cachedDefaultParsedChords = list;
  return list;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function sampleSpectrumAtHz(
  mag: Float32Array,
  freqHz: number,
  binHz: number,
): number {
  const exactBin = freqHz / binHz;
  // Cap search window to ±0.32 semitones so neighboring semitones NEVER bleed into each other
  const halfSemiHz = freqHz * 0.0185;
  const radiusBins = Math.min(1.0, halfSemiHz / binHz);
  const lo = Math.max(1, Math.floor(exactBin - radiusBins));
  const hi = Math.min(mag.length - 1, Math.ceil(exactBin + radiusBins));

  // Linearly interpolate exact target bin, and take max with any bin inside the tight ±0.32 st window
  const fIdx = Math.max(1, Math.min(mag.length - 2, Math.floor(exactBin)));
  const frac = Math.max(0, Math.min(1, exactBin - fIdx));
  let peak =
    (mag[fIdx] ?? 0) * (1 - frac) + (mag[fIdx + 1] ?? 0) * frac;

  for (let b = lo; b <= hi; b += 1) {
    const distHz = Math.abs(b * binHz - freqHz);
    if (distHz <= halfSemiHz) {
      const v = mag[b] ?? 0;
      if (v > peak) peak = v;
    }
  }
  return peak;
}

/**
 * Evaluates a clean-DI guitar audio window for polyphonic chord recognition.
 * Strictly gated by signal cleanliness (rejects heavy distortion/clipping) and confidence.
 */
export function detectPolyphonicChordWindow(
  samples: Float32Array,
  options: PolyphonicChordOptions,
): PolyphonicChordDetection {
  const sampleRate = Math.max(8000, options.sampleRate);
  const noiseGateDb = options.noiseGateDb ?? Math.max(-46, DEFAULT_NOISE_GATE_DB);
  const minConfidence = options.minConfidence ?? 0.6;
  const skipSamples = Math.min(
    Math.floor(samples.length * 0.2),
    Math.round(((options.transientSkipMs ?? 25) / 1000) * sampleRate),
  );

  const emptyChroma = new Array<number>(12).fill(0);

  if (samples.length < 512) {
    return {
      detectedSymbol: null,
      bestCandidateSymbol: null,
      confidence: 0,
      gated: true,
      gateReason: "below_noise_gate",
      chroma: emptyChroma,
      detectedMidis: [],
      detectedBassMidi: null,
      detectedBassPitchClass: null,
      signalHealth: {
        rmsDb: -96,
        crestFactor: 0,
        clippingRatio: 0,
        highBandRatio: 0,
        isCleanDi: false,
      },
      topCandidates: [],
    };
  }

  // Analyze steady body after initial pick/strum click
  const bodyStart = Math.min(skipSamples, Math.max(0, samples.length - 1024));
  const bodyLen = samples.length - bodyStart;

  let sumSq = 0;
  let peakAbs = 0;
  let clippedCount = 0;
  for (let i = bodyStart; i < samples.length; i += 1) {
    const x = samples[i] ?? 0;
    const ax = Math.abs(x);
    sumSq += x * x;
    if (ax > peakAbs) peakAbs = ax;
    if (ax >= 0.96) clippedCount += 1;
  }

  const rms = Math.sqrt(sumSq / Math.max(1, bodyLen));
  const rmsDb = linearToDbfs(rms);
  const crestFactor = rms > 1e-6 ? peakAbs / rms : 0;
  const clippingRatio = clippedCount / Math.max(1, bodyLen);

  if (rmsDb < noiseGateDb) {
    return {
      detectedSymbol: null,
      bestCandidateSymbol: null,
      confidence: 0,
      gated: true,
      gateReason: "below_noise_gate",
      chroma: emptyChroma,
      detectedMidis: [],
      detectedBassMidi: null,
      detectedBassPitchClass: null,
      signalHealth: {
        rmsDb: Number(rmsDb.toFixed(2)),
        crestFactor: Number(crestFactor.toFixed(2)),
        clippingRatio: Number(clippingRatio.toFixed(4)),
        highBandRatio: 0,
        isCleanDi: false,
      },
      topCandidates: [],
    };
  }

  // High-resolution FFT (8192 samples at 44.1/48kHz -> ~5.4 Hz/bin for tight low-string resolution)
  const fftSize = bodyLen >= 8192 ? 8192 : bodyLen >= 4096 ? 4096 : 2048;
  const fft = new Radix2Fft(fftSize);
  const hann = createHannWindow(fftSize);
  const binCount = (fftSize >> 1) + 1;
  const binHz = sampleRate / fftSize;

  const frameBuf = new Float32Array(fftSize);
  const scratchReal = new Float32Array(fftSize);
  const scratchImag = new Float32Array(fftSize);
  const mag = new Float32Array(binCount);
  const avgMag = new Float32Array(binCount);

  // Average up to 3 overlapping frames across the chord sustain to stabilize harmonics
  const hop = Math.max(512, Math.floor(fftSize / 2));
  let framesAveraged = 0;
  for (
    let pos = bodyStart;
    pos + fftSize <= samples.length && framesAveraged < 4;
    pos += hop
  ) {
    for (let k = 0; k < fftSize; k += 1) {
      frameBuf[k] = samples[pos + k] ?? 0;
    }
    fft.computeMagnitudeSpectrum(frameBuf, hann, scratchReal, scratchImag, mag);
    for (let b = 0; b < binCount; b += 1) {
      avgMag[b] = (avgMag[b] ?? 0) + (mag[b] ?? 0);
    }
    framesAveraged += 1;
  }

  if (framesAveraged === 0) {
    frameBuf.fill(0);
    for (let k = 0; k < Math.min(fftSize, bodyLen); k += 1) {
      frameBuf[k] = samples[bodyStart + k] ?? 0;
    }
    fft.computeMagnitudeSpectrum(frameBuf, hann, scratchReal, scratchImag, avgMag);
    framesAveraged = 1;
  } else {
    for (let b = 0; b < binCount; b += 1) {
      avgMag[b] = (avgMag[b] ?? 0) / framesAveraged;
    }
  }

  // Distortion / overdrive guard: clean DI electric guitar concentrates energy below ~2.8 kHz
  // and has healthy crest factor (> 1.75) without hard clipping plateaus.
  let lowMidEnergy = 0;
  let highFuzzEnergy = 0;
  for (let b = 1; b < binCount; b += 1) {
    const f = b * binHz;
    const e = (avgMag[b] ?? 0) * (avgMag[b] ?? 0);
    if (f >= 75 && f <= 2000) lowMidEnergy += e;
    else if (f >= 2800 && f <= 8500) highFuzzEnergy += e;
  }
  const highBandRatio =
    lowMidEnergy > 1e-12 ? highFuzzEnergy / (lowMidEnergy + highFuzzEnergy) : 1;

  // Hard-clipped or fuzz-saturated guitar: very low crest factor (< 1.52) OR high clipping (> 1.5%)
  // OR excessive high-frequency fizz (> 0.38)
  const isDistorted =
    clippingRatio > 0.015 ||
    (crestFactor < 1.52 && highBandRatio > 0.14) ||
    highBandRatio > 0.42;

  const signalHealth = {
    rmsDb: Number(rmsDb.toFixed(2)),
    crestFactor: Number(crestFactor.toFixed(2)),
    clippingRatio: Number(clippingRatio.toFixed(4)),
    highBandRatio: Number(highBandRatio.toFixed(3)),
    isCleanDi: !isDistorted,
  };

  if (isDistorted) {
    return {
      detectedSymbol: null,
      bestCandidateSymbol: null,
      confidence: 0,
      gated: true,
      gateReason: "distortion_detected",
      chroma: emptyChroma,
      detectedMidis: [],
      detectedBassMidi: null,
      detectedBassPitchClass: null,
      signalHealth,
      topCandidates: [],
    };
  }

  // Harmonic-comb salience across electric guitar MIDI range E2 (40) .. E6 (88)
  const minMidi = 40;
  const maxMidi = 88;
  const midiSalience = new Float32Array(maxMidi + 1);
  let maxSalience = 0;

  for (let midi = minMidi; midi <= maxMidi; midi += 1) {
    const f0 = midiToHz(midi);
    const h1 = sampleSpectrumAtHz(avgMag, f0, binHz);
    const h2 = sampleSpectrumAtHz(avgMag, f0 * 2, binHz);
    const h3 = sampleSpectrumAtHz(avgMag, f0 * 3, binHz);
    const h4 = sampleSpectrumAtHz(avgMag, f0 * 4, binHz);

    // Require genuine fundamental presence so upper harmonics alone don't hallucinate sub-notes
    if (h1 < 1e-6) continue;
    const harmonicSupport = 1.0 * h1 + 0.45 * h2 + 0.2 * h3 + 0.08 * h4;
    // Penalize octave-down ghosts where fundamental is tiny compared to 2nd harmonic
    const fundamentalRatio = h1 / Math.max(1e-6, h1 + h2);
    const ghostPenalty = fundamentalRatio < 0.28 ? 0.2 : 1.0;
    const salience = harmonicSupport * ghostPenalty;
    midiSalience[midi] = salience;
    if (salience > maxSalience) maxSalience = salience;
  }

  if (maxSalience <= 1e-6) {
    return {
      detectedSymbol: null,
      bestCandidateSymbol: null,
      confidence: 0,
      gated: true,
      gateReason: "insufficient_polyphony",
      chroma: emptyChroma,
      detectedMidis: [],
      detectedBassMidi: null,
      detectedBassPitchClass: null,
      signalHealth,
      topCandidates: [],
    };
  }

  // Suppress octave-up harmonic echoes (if midi-12 is strongly sounding, reduce midi's harmonic bleed)
  const cleanedSalience = new Float32Array(midiSalience);
  for (let midi = minMidi + 12; midi <= maxMidi; midi += 1) {
    const lowerOct = midiSalience[midi - 12] ?? 0;
    const lowerFifth = midi >= minMidi + 19 ? (midiSalience[midi - 19] ?? 0) : 0;
    cleanedSalience[midi] = Math.max(
      0,
      (cleanedSalience[midi] ?? 0) - 0.32 * lowerOct - 0.18 * lowerFifth,
    );
  }

  // Peak-pick local maxima in MIDI salience
  const peakThreshold = maxSalience * 0.2;
  const detectedMidis: number[] = [];
  for (let midi = minMidi; midi <= maxMidi; midi += 1) {
    const val = cleanedSalience[midi] ?? 0;
    if (val < peakThreshold) continue;
    const prev = midi > minMidi ? (cleanedSalience[midi - 1] ?? 0) : 0;
    const next = midi < maxMidi ? (cleanedSalience[midi + 1] ?? 0) : 0;
    if (val >= prev && val >= next) {
      detectedMidis.push(midi);
    }
  }

  // Build 12-bin chroma from local-peak MIDI notes (eliminates Hann main-lobe skirt leakage)
  const rawChroma = new Float64Array(12);
  for (const midi of detectedMidis) {
    const s = cleanedSalience[midi] ?? 0;
    rawChroma[mod12(midi)] = (rawChroma[mod12(midi)] ?? 0) + s;
  }
  // Fallback if fewer than 2 sharp peaks found
  if (detectedMidis.length < 2) {
    for (let midi = minMidi; midi <= maxMidi; midi += 1) {
      const s = cleanedSalience[midi] ?? 0;
      if (s > maxSalience * 0.16) {
        rawChroma[mod12(midi)] = (rawChroma[mod12(midi)] ?? 0) + s;
      }
    }
  }

  let chromaNorm = 0;
  for (let pc = 0; pc < 12; pc += 1) {
    chromaNorm += (rawChroma[pc] ?? 0) * (rawChroma[pc] ?? 0);
  }
  chromaNorm = Math.sqrt(chromaNorm);
  const chroma = Array.from({ length: 12 }, (_, pc) =>
    chromaNorm > 1e-9 ? Number(((rawChroma[pc] ?? 0) / chromaNorm).toFixed(4)) : 0,
  );

  // Determine prominent bass pitch (lowest detected MIDI with >= 22% of max salience)
  let detectedBassMidi: number | null = null;
  for (const m of detectedMidis) {
    if ((cleanedSalience[m] ?? 0) >= maxSalience * 0.22) {
      detectedBassMidi = m;
      break;
    }
  }
  const detectedBassPitchClass =
    detectedBassMidi !== null ? mod12(detectedBassMidi) : null;

  // Build candidate chord list
  const candidateMap = new Map<string, ParsedChord>();
  if (options.candidateSymbols && options.candidateSymbols.length > 0) {
    for (const sym of options.candidateSymbols) {
      try {
        const parsed = parseChordSymbol(sym);
        candidateMap.set(parsed.symbol, parsed);
      } catch {
        // Ignore invalid custom symbol
      }
    }
  }
  // Always include standard fusion vocabulary templates alongside explicit candidates
  for (const parsed of getDefaultTemplateChords()) {
    if (!candidateMap.has(parsed.symbol)) {
      candidateMap.set(parsed.symbol, parsed);
    }
  }

  const detectedPcSet = new Set(detectedMidis.map((m) => mod12(m)));

  // Score each candidate chord template
  const scoredCandidates: PolyphonicChordCandidateScore[] = [];

  for (const chord of candidateMap.values()) {
    const template = new Float64Array(12);
    const requiredPcs = new Set<number>();

    for (const deg of chord.degrees) {
      let weight = 0.85;
      if (deg.role === "root") weight = 1.05;
      else if (deg.role === "third") weight = 1.15;
      else if (deg.role === "seventh") weight = 1.1;
      else if (deg.role === "fifth") weight = 0.65; // 5th is often omitted in jazz/fusion voicings!
      else if (deg.role === "extension") weight = 1.15; // #11, 9, 13 define fusion color!

      template[deg.pitchClass] = Math.max(template[deg.pitchClass] ?? 0, weight);
      if (deg.role !== "fifth") {
        requiredPcs.add(deg.pitchClass);
      }
    }

    if (chord.isSlashChord) {
      template[chord.bassPitchClass] = Math.max(
        template[chord.bassPitchClass] ?? 0,
        1.25,
      );
      requiredPcs.add(chord.bassPitchClass);
    }

    // Cosine similarity between chroma and chord template
    let dot = 0;
    let tplSq = 0;
    let outOfChordEnergy = 0;
    for (let pc = 0; pc < 12; pc += 1) {
      const cVal = chroma[pc] ?? 0;
      const tVal = template[pc] ?? 0;
      dot += cVal * tVal;
      tplSq += tVal * tVal;
      if (tVal === 0) {
        outOfChordEnergy += cVal * cVal;
      }
    }
    const cosine = tplSq > 1e-9 ? dot / Math.sqrt(tplSq) : 0;

    // Essential tone coverage (R, 3/sus, 7, extensions, slash bass — forgiving omitted 5th)
    let covered = 0;
    for (const pc of requiredPcs) {
      if (detectedPcSet.has(pc) || (chroma[pc] ?? 0) >= 0.18) {
        covered += 1;
      }
    }
    const chordToneCoverage =
      requiredPcs.size > 0 ? covered / requiredPcs.size : 0;

    const bassMatched =
      detectedBassPitchClass !== null &&
      detectedBassPitchClass === chord.bassPitchClass;

    // Bass matching bonus (crucial for slash chords like Fmaj7/G vs G9sus4)
    const bassAdjustment = chord.isSlashChord
      ? bassMatched
        ? 0.2
        : -0.26
      : bassMatched
        ? 0.14
        : -0.14;

    // Slight specificity reward for matching rich fusion extensions cleanly without extra tones
    const specificityBonus =
      chord.extensionPitchClasses.length > 0 && chordToneCoverage >= 0.85
        ? 0.05 * Math.min(2, chord.extensionPitchClasses.length)
        : 0;

    // Penalize out-of-chord leakage (e.g. don't misread a 4-note chord as a simple triad)
    const leakagePenalty = outOfChordEnergy * 0.55;

    const totalScore =
      0.55 * cosine +
      0.4 * chordToneCoverage +
      bassAdjustment +
      specificityBonus -
      leakagePenalty;

    scoredCandidates.push({
      symbol: chord.symbol,
      score: Number(clamp(totalScore, 0, 1.35).toFixed(4)),
      chordToneCoverage: Number(chordToneCoverage.toFixed(3)),
      bassMatched,
    });
  }

  scoredCandidates.sort((a, b) => b.score - a.score);
  const topCandidates = scoredCandidates.slice(0, 5);
  const best = topCandidates[0] ?? null;
  const second = topCandidates[1] ?? null;

  if (!best || detectedPcSet.size < 2) {
    return {
      detectedSymbol: null,
      bestCandidateSymbol: best?.symbol ?? null,
      confidence: 0,
      gated: true,
      gateReason: "insufficient_polyphony",
      chroma,
      detectedMidis,
      detectedBassMidi,
      detectedBassPitchClass,
      signalHealth,
      topCandidates,
    };
  }

  // Calibrate confidence from score strength, coverage, and separation from runner-up
  const margin = second ? Math.max(0, best.score - second.score) : 0.25;
  const rawConf =
    0.58 * clamp(best.score, 0, 1) +
    0.27 * best.chordToneCoverage +
    0.15 * clamp(margin / 0.12, 0, 1);
  const confidence = Number(clamp(rawConf, 0, 1).toFixed(3));

  const gated = confidence < minConfidence || best.chordToneCoverage < 0.6;

  return {
    detectedSymbol: gated ? null : best.symbol,
    bestCandidateSymbol: best.symbol,
    confidence,
    gated,
    gateReason: gated ? "low_confidence" : "none",
    chroma,
    detectedMidis,
    detectedBassMidi,
    detectedBassPitchClass,
    signalHealth,
    topCandidates,
  };
}

/**
 * Runs polyphonic chord recognition over explicit time windows (or equal beat windows) of a clean DI take.
 */
export function detectPolyphonicChordsInTake(
  samples: Float32Array,
  options: PolyphonicChordOptions & {
    windows?: ReadonlyArray<{ startTimeSec: number; endTimeSec: number }>;
    windowDurationSec?: number;
  },
): PolyphonicChordEvent[] {
  const sr = Math.max(8000, options.sampleRate);
  const totalDur = samples.length / sr;
  const windows =
    options.windows && options.windows.length > 0
      ? options.windows
      : (() => {
          const step = Math.max(0.25, options.windowDurationSec ?? 1.0);
          const list: Array<{ startTimeSec: number; endTimeSec: number }> = [];
          for (let t = 0; t + 0.15 < totalDur; t += step) {
            list.push({
              startTimeSec: t,
              endTimeSec: Math.min(totalDur, t + step),
            });
          }
          return list;
        })();

  const events: PolyphonicChordEvent[] = [];
  for (let i = 0; i < windows.length; i += 1) {
    const win = windows[i]!;
    const startIdx = Math.max(0, Math.floor(win.startTimeSec * sr));
    const endIdx = Math.min(samples.length, Math.ceil(win.endTimeSec * sr));
    if (endIdx - startIdx < 512) continue;

    const slice = samples.subarray(startIdx, endIdx);
    const detection = detectPolyphonicChordWindow(slice, options);
    events.push({
      id: `chord-${i + 1}`,
      startTimeSec: Number(win.startTimeSec.toFixed(4)),
      endTimeSec: Number(win.endTimeSec.toFixed(4)),
      ...detection,
    });
  }

  return events;
}
