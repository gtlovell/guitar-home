/**
 * Pure TypeScript Riff-Responsive PCM Backing Band Synthesizer (M11: LOV-283 & LOV-284).
 *
 * Renders stereo 16-bit-ready Float32 PCM drums, bass, and optional electric piano/keys
 * locked to a riff's analyzed tempo, beat grid, key, chord outline, and style prompt.
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import { midiFloatToFrequency } from "../dsp/pitch-mpm";
import { mod12 } from "../theory/chords";
import type {
  BackingStylePresetId,
  RiffAnalysisResult,
  RiffChordSegment,
} from "./types";

export interface BandSynthOptions {
  stylePreset: BackingStylePresetId;
  stylePrompt: string;
  /** Number of bars to render (e.g. 4, 8, or 16). */
  bars: number;
  includeKeys: boolean;
  sampleRate?: number;
  /** Optional explicit BPM override (defaults to analysis.bpm). */
  bpmOverride?: number;
  /** Optional initial beat-1 offset in seconds (useful for testing alignment recovery!). */
  initialOffsetSec?: number;
  /** Optional simulated unwanted generated guitar bleed (useful for testing M3 guitar stripping). */
  includeSimulatedGuitarBleed?: boolean;
  seed?: number;
}

export interface SynthesizedBandResult {
  stereoMix: [Float32Array, Float32Array];
  drums: [Float32Array, Float32Array];
  bass: [Float32Array, Float32Array];
  keys: [Float32Array, Float32Array];
  sampleRate: number;
  frameCount: number;
  durationSec: number;
  bpm: number;
  bars: number;
  resolvedStyle: BackingStylePresetId;
}

function createPrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Infers effective groove style and modifiers from both preset selection and freeform prompt text.
 */
export function parseStylePromptModifiers(
  preset: BackingStylePresetId,
  prompt: string,
): {
  effectiveStyle: BackingStylePresetId;
  density: number; // 0.65..1.35
  swingRatio: number; // 0..0.33
  disableKeys: boolean;
  halfTime: boolean;
} {
  const lower = prompt.toLowerCase();
  let effectiveStyle: BackingStylePresetId = preset;
  if (/\b(funk|pocket|slap|clav)\b/.test(lower)) effectiveStyle = "tight_funk";
  else if (/\b(fusion|linear|holdsworth|govan|howe)\b/.test(lower))
    effectiveStyle = "smooth_fusion";
  else if (/\b(jazz|swing|walking|bebop)\b/.test(lower))
    effectiveStyle = "smooth_jazz";
  else if (/\b(rock|punk|metal|arena|driving|anthem)\b/.test(lower))
    effectiveStyle = "singing_rock";
  else if (/\b(soul|r&b|rnb|neo-?soul|chill|lofi)\b/.test(lower))
    effectiveStyle = "neo_soul";

  let density = 1.0;
  if (/\b(busy|active|syncopated|intense|dense|double)\b/.test(lower)) density = 1.25;
  if (/\b(sparse|minimal|laid-?back|stripped|open|space)\b/.test(lower)) density = 0.72;

  const swingRatio =
    /\b(swing|swung|shuffle|triplet)\b/.test(lower) || effectiveStyle === "smooth_jazz"
      ? 0.24
      : /\b(neo-?soul|laid-?back)\b/.test(lower)
        ? 0.08
        : 0;

  const disableKeys = /\b(no keys|drums and bass only|bass and drums only|trio)\b/.test(
    lower,
  );
  const halfTime = /\b(half-?time|halftime)\b/.test(lower);

  return { effectiveStyle, density, swingRatio, disableKeys, halfTime };
}

function addKick(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  sampleRate: number,
  velocity: number,
): void {
  const len = Math.round(sampleRate * 0.22);
  let phase = 0;
  for (let i = 0; i < len; i += 1) {
    const idx = startSample + i;
    if (idx < 0 || idx >= left.length) continue;
    const t = i / sampleRate;
    // Fast pitch drop 150 Hz -> 48 Hz gives tight modern kick punch
    const freq = 48 + 108 * Math.exp(-t * 34);
    phase += (2 * Math.PI * freq) / sampleRate;
    const env = Math.exp(-t * 16) * Math.min(1, t / 0.002);
    const click = Math.exp(-t * 220) * Math.sin(2 * Math.PI * 1800 * t) * 0.18;
    const val = (Math.sin(phase) * env + click) * 0.62 * velocity;
    left[idx] = (left[idx] ?? 0) + val;
    right[idx] = (right[idx] ?? 0) + val;
  }
}

function addSnare(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  sampleRate: number,
  velocity: number,
  rand: () => number,
  isGhost = false,
): void {
  const dur = isGhost ? 0.09 : 0.19;
  const len = Math.round(sampleRate * dur);
  let prevNoise = 0;
  for (let i = 0; i < len; i += 1) {
    const idx = startSample + i;
    if (idx < 0 || idx >= left.length) continue;
    const t = i / sampleRate;
    const raw = rand() * 2 - 1;
    // High-pass emphasis for snare wires
    const hp = raw - 0.55 * prevNoise;
    prevNoise = raw;
    const noiseEnv = Math.exp(-t * (isGhost ? 34 : 20));
    const bodyEnv = Math.exp(-t * (isGhost ? 40 : 24));
    const body = Math.sin(2 * Math.PI * (isGhost ? 215 : 185) * t) * bodyEnv * 0.42;
    const snap = hp * noiseEnv * (isGhost ? 0.32 : 0.55);
    const val = (body + snap) * 0.52 * velocity;
    left[idx] = (left[idx] ?? 0) + val * 0.98;
    right[idx] = (right[idx] ?? 0) + val * 1.02;
  }
}

function addHiHat(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  sampleRate: number,
  velocity: number,
  rand: () => number,
  open = false,
  pan = 0.18,
): void {
  const dur = open ? 0.24 : 0.055;
  const len = Math.round(sampleRate * dur);
  let p1 = 0;
  let p2 = 0;
  const gainL = Math.cos(((pan + 1) * Math.PI) / 4);
  const gainR = Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < len; i += 1) {
    const idx = startSample + i;
    if (idx < 0 || idx >= left.length) continue;
    const t = i / sampleRate;
    const n = rand() * 2 - 1;
    const hp = n - 0.85 * p1 + 0.35 * p2;
    p2 = p1;
    p1 = n;
    const metallic =
      (Math.sin(2 * Math.PI * 6400 * t) + Math.sin(2 * Math.PI * 8720 * t)) * 0.14;
    const env = Math.exp(-t * (open ? 12 : 68)) * Math.min(1, t / 0.0012);
    const val = (hp * 0.7 + metallic) * env * 0.24 * velocity;
    left[idx] = (left[idx] ?? 0) + val * gainL;
    right[idx] = (right[idx] ?? 0) + val * gainR;
  }
}

function addBassNote(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  durationSec: number,
  midiPitch: number,
  sampleRate: number,
  velocity: number,
  punch = 1.0,
): void {
  const len = Math.max(16, Math.round(durationSec * sampleRate));
  const f0 = midiFloatToFrequency(midiPitch);
  const w0 = (2 * Math.PI * f0) / sampleRate;
  const releaseSamples = Math.min(len, Math.round(sampleRate * 0.025));

  for (let i = 0; i < len; i += 1) {
    const idx = startSample + i;
    if (idx < 0 || idx >= left.length) continue;
    const t = i / sampleRate;
    const attack = Math.min(1, t / 0.005);
    const decay = 0.65 + 0.35 * Math.exp(-t * 6.5);
    const rel =
      i >= len - releaseSamples
        ? Math.max(0, (len - i) / Math.max(1, releaseSamples))
        : 1;
    // Bright pluck harmonic decays fast so bass stays warm & deep in low end
    const h2 = 0.44 * Math.exp(-t * 4.2) * punch;
    const h3 = 0.18 * Math.exp(-t * 9.5) * punch;
    const sig =
      Math.sin(w0 * i) + h2 * Math.sin(2 * w0 * i) + h3 * Math.sin(3 * w0 * i);
    const val = sig * attack * decay * rel * 0.34 * velocity;
    left[idx] = (left[idx] ?? 0) + val;
    right[idx] = (right[idx] ?? 0) + val;
  }
}

function addRhodesChord(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  durationSec: number,
  midiNotes: readonly number[],
  sampleRate: number,
  velocity: number,
): void {
  const len = Math.max(32, Math.round(durationSec * sampleRate));
  const releaseSamples = Math.min(len, Math.round(sampleRate * 0.05));
  const perNoteGain = 0.14 / Math.max(1, Math.sqrt(midiNotes.length));

  for (let nIdx = 0; nIdx < midiNotes.length; nIdx += 1) {
    const midi = midiNotes[nIdx]!;
    const f0 = midiFloatToFrequency(midi);
    const w0 = (2 * Math.PI * f0) / sampleRate;
    // Subtle stereo spread across voicing
    const pan = midiNotes.length > 1 ? -0.35 + (nIdx / (midiNotes.length - 1)) * 0.7 : 0;
    const gainL = Math.cos(((pan + 1) * Math.PI) / 4);
    const gainR = Math.sin(((pan + 1) * Math.PI) / 4);

    for (let i = 0; i < len; i += 1) {
      const idx = startSample + i;
      if (idx < 0 || idx >= left.length) continue;
      const t = i / sampleRate;
      const attack = Math.min(1, t / 0.012);
      const decay = Math.exp(-t * 1.45);
      const rel =
        i >= len - releaseSamples
          ? Math.max(0, (len - i) / Math.max(1, releaseSamples))
          : 1;
      const tine = 0.22 * Math.exp(-t * 14) * Math.sin(7 * w0 * i);
      const body = Math.sin(w0 * i) + 0.18 * Math.sin(2 * w0 * i) + tine;
      const val = body * attack * decay * rel * perNoteGain * velocity;
      left[idx] = (left[idx] ?? 0) + val * gainL;
      right[idx] = (right[idx] ?? 0) + val * gainR;
    }
  }
}

function chordToBassRootMidi(rootPc: number): number {
  // Place electric bass root comfortably in E1 (28) .. Eb2 (39)
  let midi = 36 + mod12(rootPc);
  while (midi > 43) midi -= 12;
  while (midi < 28) midi += 12;
  return midi;
}

function chordToRhodesVoicing(chord: RiffChordSegment): number[] {
  const base = 48 + mod12(chord.rootPitchClass); // C3..B3
  const root = base > 55 ? base - 12 : base;
  switch (chord.quality) {
    case "minor":
      return [root, root + 3, root + 7, root + 14];
    case "minor7":
      return [root, root + 3, root + 7, root + 10, root + 14];
    case "dominant7":
      return [root, root + 4, root + 10, root + 14];
    case "major7":
      return [root, root + 4, root + 7, root + 11, root + 14];
    case "sus4":
      return [root, root + 5, root + 7, root + 10];
    case "power":
      return [root, root + 7, root + 12];
    default:
      return [root, root + 4, root + 7, root + 14];
  }
}

/**
 * Synthesizes a riff-responsive stereo band backing track (drums, bass, optional keys)
 * strictly matching the analyzed riff's tempo, key, and chord changes.
 */
export function synthesizeRiffBackingBandPcm(
  analysis: RiffAnalysisResult,
  options: BandSynthOptions,
): SynthesizedBandResult {
  const sampleRate = options.sampleRate ?? analysis.sampleRate ?? 44100;
  const bpm = Math.max(40, Math.min(240, options.bpmOverride ?? analysis.bpm));
  const beatsPerBar = analysis.beatsPerBar || 4;
  const bars = Math.max(1, Math.min(32, Math.round(options.bars)));
  const beatSec = 60 / bpm;
  const initialOffsetSec = Math.max(0, options.initialOffsetSec ?? 0);
  const durationSec = initialOffsetSec + bars * beatsPerBar * beatSec;
  const frameCount = Math.max(1, Math.round(durationSec * sampleRate));

  const mods = parseStylePromptModifiers(options.stylePreset, options.stylePrompt);
  const seed =
    (options.seed ?? 0x51a7b3) ^
    hashString(`${mods.effectiveStyle}:${options.stylePrompt}:${bpm}:${analysis.key}`);
  const rand = createPrng(seed);

  const drumsL = new Float32Array(frameCount);
  const drumsR = new Float32Array(frameCount);
  const bassL = new Float32Array(frameCount);
  const bassR = new Float32Array(frameCount);
  const keysL = new Float32Array(frameCount);
  const keysR = new Float32Array(frameCount);

  const chords =
    analysis.chords.length > 0
      ? analysis.chords
      : [
          {
            bar: 1,
            startBeat: 0,
            durationBeats: beatsPerBar,
            startSec: 0,
            endSec: beatsPerBar * beatSec,
            symbol: analysis.keyMode === "major" ? analysis.keyRoot : `${analysis.keyRoot}m`,
            rootPitchClass: analysis.keyRootPitchClass,
            quality:
              analysis.keyMode === "major" ? ("major" as const) : ("minor" as const),
            confidence: 0.7,
          },
        ];

  const beatToSample = (barIdx: number, beatInBar: number): number => {
    const frac = beatInBar - Math.floor(beatInBar);
    let swungBeat = beatInBar;
    if (mods.swingRatio > 0 && Math.abs(frac - 0.5) < 0.08) {
      swungBeat = Math.floor(beatInBar) + 0.5 + mods.swingRatio * 0.5;
    }
    const sec = initialOffsetSec + (barIdx * beatsPerBar + swungBeat) * beatSec;
    return Math.round(sec * sampleRate);
  };

  for (let bar = 0; bar < bars; bar += 1) {
    const chord = chords[bar % chords.length]!;
    const nextChord = chords[(bar + 1) % chords.length]!;
    const rootMidi = chordToBassRootMidi(chord.rootPitchClass);
    const nextRootMidi = chordToBassRootMidi(nextChord.rootPitchClass);
    const fifthMidi = rootMidi + 7;
    const octaveMidi = rootMidi + 12;
    const thirdMidi =
      chord.quality === "minor" || chord.quality === "minor7"
        ? rootMidi + 3
        : rootMidi + 4;
    const seventhMidi = chord.quality === "major7" ? rootMidi + 11 : rootMidi + 10;

    // 1. Drums per style
    if (mods.effectiveStyle === "tight_funk") {
      addKick(drumsL, drumsR, beatToSample(bar, 0), sampleRate, 1.0);
      addKick(drumsL, drumsR, beatToSample(bar, 0.75), sampleRate, 0.74);
      addKick(drumsL, drumsR, beatToSample(bar, 2.5), sampleRate, 0.9);
      if (mods.density >= 1.0) {
        addKick(drumsL, drumsR, beatToSample(bar, 3.25), sampleRate, 0.7);
      }
      addSnare(drumsL, drumsR, beatToSample(bar, mods.halfTime ? 2.0 : 1.0), sampleRate, 0.95, rand);
      if (!mods.halfTime) {
        addSnare(drumsL, drumsR, beatToSample(bar, 3.0), sampleRate, 0.98, rand);
      }
      addSnare(drumsL, drumsR, beatToSample(bar, 1.75), sampleRate, 0.36, rand, true);
      addSnare(drumsL, drumsR, beatToSample(bar, 2.25), sampleRate, 0.34, rand, true);
      addSnare(drumsL, drumsR, beatToSample(bar, 3.75), sampleRate, 0.4, rand, true);

      const step = mods.density < 0.85 ? 0.5 : 0.25;
      for (let b = 0; b < beatsPerBar; b += step) {
        const isDown = Math.abs(b - Math.round(b)) < 0.01;
        const isOpen = Math.abs(b - 3.5) < 0.01;
        addHiHat(
          drumsL,
          drumsR,
          beatToSample(bar, b),
          sampleRate,
          isDown ? 0.78 : 0.44,
          rand,
          isOpen,
        );
      }
    } else if (mods.effectiveStyle === "smooth_jazz") {
      addKick(drumsL, drumsR, beatToSample(bar, 0), sampleRate, 0.65);
      addKick(drumsL, drumsR, beatToSample(bar, 2.0), sampleRate, 0.55);
      addSnare(drumsL, drumsR, beatToSample(bar, 2.5), sampleRate, 0.34, rand, true);
      for (let b = 0; b < beatsPerBar; b += 1) {
        addHiHat(drumsL, drumsR, beatToSample(bar, b), sampleRate, 0.72, rand, true, 0.3);
        if (b % 2 === 1) {
          addHiHat(drumsL, drumsR, beatToSample(bar, b + 0.5), sampleRate, 0.5, rand, false, 0.3);
          addHiHat(drumsL, drumsR, beatToSample(bar, b), sampleRate, 0.6, rand, false, -0.25);
        }
      }
    } else if (mods.effectiveStyle === "smooth_fusion") {
      addKick(drumsL, drumsR, beatToSample(bar, 0), sampleRate, 0.94);
      addKick(drumsL, drumsR, beatToSample(bar, 1.5), sampleRate, 0.78);
      addKick(drumsL, drumsR, beatToSample(bar, 2.25), sampleRate, 0.82);
      addSnare(drumsL, drumsR, beatToSample(bar, 1.0), sampleRate, 0.9, rand);
      addSnare(drumsL, drumsR, beatToSample(bar, 3.0), sampleRate, 0.92, rand);
      addSnare(drumsL, drumsR, beatToSample(bar, 2.75), sampleRate, 0.42, rand, true);
      for (let b = 0; b < beatsPerBar; b += 0.5) {
        addHiHat(
          drumsL,
          drumsR,
          beatToSample(bar, b),
          sampleRate,
          b % 1 === 0 ? 0.72 : 0.48,
          rand,
          Math.abs(b - 2.5) < 0.01,
        );
      }
    } else if (mods.effectiveStyle === "neo_soul") {
      addKick(drumsL, drumsR, beatToSample(bar, 0), sampleRate, 0.96);
      addKick(drumsL, drumsR, beatToSample(bar, 2.25), sampleRate, 0.84);
      addKick(drumsL, drumsR, beatToSample(bar, 2.75), sampleRate, 0.7);
      addSnare(drumsL, drumsR, beatToSample(bar, 1.0), sampleRate, 0.86, rand);
      addSnare(drumsL, drumsR, beatToSample(bar, 3.0), sampleRate, 0.88, rand);
      for (let b = 0; b < beatsPerBar; b += 0.5) {
        addHiHat(drumsL, drumsR, beatToSample(bar, b), sampleRate, 0.56, rand, false);
      }
    } else {
      // singing_rock
      addKick(drumsL, drumsR, beatToSample(bar, 0), sampleRate, 1.0);
      addKick(drumsL, drumsR, beatToSample(bar, 2.0), sampleRate, 0.92);
      addKick(drumsL, drumsR, beatToSample(bar, 2.5), sampleRate, 0.82);
      addSnare(drumsL, drumsR, beatToSample(bar, 1.0), sampleRate, 0.98, rand);
      addSnare(drumsL, drumsR, beatToSample(bar, 3.0), sampleRate, 1.0, rand);
      for (let b = 0; b < beatsPerBar; b += 0.5) {
        addHiHat(
          drumsL,
          drumsR,
          beatToSample(bar, b),
          sampleRate,
          b % 1 === 0 ? 0.74 : 0.52,
          rand,
          b === 3.5,
        );
      }
    }

    // 2. Bass line locked to chord outline & style
    const approachMidi =
      nextRootMidi > rootMidi ? nextRootMidi - 1 : nextRootMidi + 1;

    if (mods.effectiveStyle === "tight_funk") {
      addBassNote(bassL, bassR, beatToSample(bar, 0), beatSec * 0.55, rootMidi, sampleRate, 0.95, 1.25);
      addBassNote(bassL, bassR, beatToSample(bar, 0.75), beatSec * 0.35, octaveMidi, sampleRate, 0.8, 1.35);
      addBassNote(bassL, bassR, beatToSample(bar, 1.5), beatSec * 0.4, seventhMidi, sampleRate, 0.78, 1.15);
      addBassNote(bassL, bassR, beatToSample(bar, 2.0), beatSec * 0.45, rootMidi, sampleRate, 0.88, 1.2);
      addBassNote(bassL, bassR, beatToSample(bar, 2.5), beatSec * 0.45, fifthMidi, sampleRate, 0.82, 1.2);
      addBassNote(bassL, bassR, beatToSample(bar, 3.5), beatSec * 0.42, approachMidi, sampleRate, 0.75, 1.1);
    } else if (mods.effectiveStyle === "smooth_jazz") {
      // Classic 4-to-the-bar walking bass
      addBassNote(bassL, bassR, beatToSample(bar, 0), beatSec * 0.92, rootMidi, sampleRate, 0.88, 0.8);
      addBassNote(bassL, bassR, beatToSample(bar, 1), beatSec * 0.92, thirdMidi, sampleRate, 0.8, 0.75);
      addBassNote(bassL, bassR, beatToSample(bar, 2), beatSec * 0.92, fifthMidi, sampleRate, 0.84, 0.75);
      addBassNote(bassL, bassR, beatToSample(bar, 3), beatSec * 0.92, approachMidi, sampleRate, 0.78, 0.75);
    } else if (mods.effectiveStyle === "smooth_fusion") {
      addBassNote(bassL, bassR, beatToSample(bar, 0), beatSec * 0.9, rootMidi, sampleRate, 0.94, 1.1);
      addBassNote(bassL, bassR, beatToSample(bar, 1.5), beatSec * 0.6, fifthMidi, sampleRate, 0.82, 1.1);
      addBassNote(bassL, bassR, beatToSample(bar, 2.25), beatSec * 0.65, octaveMidi, sampleRate, 0.8, 1.15);
      addBassNote(bassL, bassR, beatToSample(bar, 3.0), beatSec * 0.5, seventhMidi, sampleRate, 0.76, 1.0);
      addBassNote(bassL, bassR, beatToSample(bar, 3.5), beatSec * 0.45, approachMidi, sampleRate, 0.78, 1.0);
    } else if (mods.effectiveStyle === "neo_soul") {
      addBassNote(bassL, bassR, beatToSample(bar, 0), beatSec * 1.8, rootMidi, sampleRate, 0.96, 0.75);
      addBassNote(bassL, bassR, beatToSample(bar, 2.25), beatSec * 1.1, fifthMidi, sampleRate, 0.84, 0.75);
      addBassNote(bassL, bassR, beatToSample(bar, 3.5), beatSec * 0.45, approachMidi, sampleRate, 0.74, 0.75);
    } else {
      // singing_rock driving 8ths
      for (let b = 0; b < beatsPerBar; b += 0.5) {
        const pitch =
          b === 3.5 ? approachMidi : b >= 2.5 && b < 3.5 ? fifthMidi : rootMidi;
        addBassNote(
          bassL,
          bassR,
          beatToSample(bar, b),
          beatSec * 0.46,
          pitch,
          sampleRate,
          b % 1 === 0 ? 0.9 : 0.76,
          1.15,
        );
      }
    }

    // 3. Optional Electric Piano / Keys comping
    if (options.includeKeys && !mods.disableKeys) {
      const voicing = chordToRhodesVoicing(chord);
      if (mods.effectiveStyle === "tight_funk") {
        addRhodesChord(keysL, keysR, beatToSample(bar, 0), beatSec * 0.45, voicing, sampleRate, 0.8);
        addRhodesChord(keysL, keysR, beatToSample(bar, 1.5), beatSec * 0.4, voicing, sampleRate, 0.7);
        addRhodesChord(keysL, keysR, beatToSample(bar, 2.75), beatSec * 0.35, voicing, sampleRate, 0.65);
      } else {
        addRhodesChord(
          keysL,
          keysR,
          beatToSample(bar, 0),
          beatSec * Math.min(3.6, beatsPerBar - 0.25),
          voicing,
          sampleRate,
          0.78,
        );
      }
    }
  }

  // Mix down full stereo track (with optional simulated guitar bleed for stem-stripping tests)
  const mixL = new Float32Array(frameCount);
  const mixR = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    let l = (drumsL[i] ?? 0) + (bassL[i] ?? 0) + (keysL[i] ?? 0);
    let r = (drumsR[i] ?? 0) + (bassR[i] ?? 0) + (keysR[i] ?? 0);
    if (options.includeSimulatedGuitarBleed) {
      // 880 Hz mid-band lead guitar bleed that M3 stem separation strips into the guitar stem
      const t = i / sampleRate;
      const lead = Math.sin(2 * Math.PI * 880 * t) * 0.14;
      l += lead;
      r += lead;
    }
    mixL[i] = Math.tanh(l);
    mixR[i] = Math.tanh(r);
  }

  return {
    stereoMix: [mixL, mixR],
    drums: [drumsL, drumsR],
    bass: [bassL, bassR],
    keys: [keysL, keysR],
    sampleRate,
    frameCount,
    durationSec,
    bpm,
    bars,
    resolvedStyle: mods.effectiveStyle,
  };
}
