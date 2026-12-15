/**
 * Pure TypeScript, rule-based, style-aware improvisation phrase generator with
 * strong-beat chord-tone targeting, Viterbi playability solver routing,
 * interval+rhythm n-gram variety fingerprinting, and deterministic shareable
 * seed URL encoding (M7: LOV-273).
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import {
  MAX_FRET,
  MIN_FRET,
  STANDARD_GUITAR_TUNING,
  midiToNoteName,
  stringFretToMidi,
} from "../music/constants";
import type { LessonDocument, PracticeCue, Technique, TempoBeat } from "../schema/lesson";
import { solvePlayability, type PlayabilityNoteInput } from "../tab/playabilitySolver";
import {
  mod12,
  pitchClassToName,
  resolveScalePitchClasses,
  SCALE_DEFINITIONS,
  type ParsedChord,
  type ScaleId,
} from "../theory/chords";
import {
  flattenProgressionTimeline,
  getChordSpanAtBeat,
  type ImprovStyleId,
  type ProgressionChordSpan,
  type ProgressionTimeline,
} from "../theory/progressions";
import { computePhraseFingerprint, evaluateNearDuplicate } from "./fingerprint";
import {
  IMPROV_STYLE_PROFILES,
  type GeneratedPhrase,
  type ImprovShareState,
  type PhraseGeneratorOptions,
  type PhraseNoteDetail,
} from "./types";

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (Mulberry32)
// ---------------------------------------------------------------------------

export function normalizeSeed(seed?: number | string): number {
  if (typeof seed === "number" && Number.isFinite(seed)) {
    return (Math.abs(Math.floor(seed)) % 2147483647) || 1;
  }
  if (typeof seed === "string" && seed.trim().length > 0) {
    const s = seed.trim();
    if (/^\d+$/.test(s)) {
      return (Math.abs(Number.parseInt(s, 10)) % 2147483647) || 1;
    }
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % 2147483647 || 1;
  }
  return 1337;
}

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickRandom<T>(rng: () => number, list: readonly T[]): T {
  const idx = Math.floor(rng() * list.length);
  return list[Math.min(list.length - 1, Math.max(0, idx))]!;
}

// ---------------------------------------------------------------------------
// Style Rhythm & Contour Templates (4-beat bar slots in quarter-note beats)
// ---------------------------------------------------------------------------

interface RhythmSlot {
  offset: number; // beat offset within bar [0..4)
  duration: number; // duration in quarter-note beats
  accent?: boolean;
  ghostCandidate?: boolean;
  bendCandidate?: boolean;
  legatoBurst?: boolean;
}

const STYLE_RHYTHM_CELLS: Record<ImprovStyleId, readonly (readonly RhythmSlot[])[]> = {
  fusion_legato: [
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 0.25, legatoBurst: true },
      { offset: 0.75, duration: 0.25, legatoBurst: true },
      { offset: 1.0, duration: 0.25, legatoBurst: true },
      { offset: 1.25, duration: 0.25, legatoBurst: true },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.25, legatoBurst: true },
      { offset: 2.75, duration: 0.25, legatoBurst: true },
      { offset: 3.0, duration: 1.0 },
    ],
    [
      { offset: 0, duration: 0.25, accent: true },
      { offset: 0.25, duration: 0.25, legatoBurst: true },
      { offset: 0.5, duration: 0.25, legatoBurst: true },
      { offset: 0.75, duration: 0.25, legatoBurst: true },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.25, accent: true },
      { offset: 2.25, duration: 0.25, legatoBurst: true },
      { offset: 2.5, duration: 0.25, legatoBurst: true },
      { offset: 2.75, duration: 0.75 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 1.0, accent: true },
      { offset: 1.0, duration: 0.25 },
      { offset: 1.25, duration: 0.25, legatoBurst: true },
      { offset: 1.5, duration: 0.25, legatoBurst: true },
      { offset: 1.75, duration: 0.25, legatoBurst: true },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0.5, duration: 0.25 },
      { offset: 0.75, duration: 0.25, legatoBurst: true },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.25, legatoBurst: true },
      { offset: 1.75, duration: 0.25, legatoBurst: true },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.25, legatoBurst: true },
      { offset: 2.75, duration: 0.25, legatoBurst: true },
      { offset: 3.0, duration: 0.25, legatoBurst: true },
      { offset: 3.25, duration: 0.75 },
    ],
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 0.5 },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.25, legatoBurst: true },
      { offset: 1.75, duration: 0.25, legatoBurst: true },
      { offset: 2.0, duration: 1.0, accent: true },
      { offset: 3.0, duration: 0.25, legatoBurst: true },
      { offset: 3.25, duration: 0.25, legatoBurst: true },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 0.75, accent: true },
      { offset: 0.75, duration: 0.25, legatoBurst: true },
      { offset: 1.0, duration: 0.25, legatoBurst: true },
      { offset: 1.25, duration: 0.25, legatoBurst: true },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.25, accent: true },
      { offset: 2.25, duration: 0.25, legatoBurst: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 1.0 },
    ],
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 0.25, legatoBurst: true },
      { offset: 0.75, duration: 0.75 },
      { offset: 1.5, duration: 0.25, legatoBurst: true },
      { offset: 1.75, duration: 0.25, legatoBurst: true },
      { offset: 2.0, duration: 0.75, accent: true },
      { offset: 2.75, duration: 0.25, legatoBurst: true },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 0.25, accent: true },
      { offset: 0.25, duration: 0.25, legatoBurst: true },
      { offset: 0.5, duration: 0.5 },
      { offset: 1.0, duration: 0.75 },
      { offset: 1.75, duration: 0.25, legatoBurst: true },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.25, legatoBurst: true },
      { offset: 2.75, duration: 0.25, legatoBurst: true },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
  ],

  smooth_jazz: [
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 0.5 },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 1.0, accent: true },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 1.0, accent: true },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 1.0 },
    ],
    [
      { offset: 0.5, duration: 0.5 },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.75, accent: true },
      { offset: 2.75, duration: 0.25 },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 1.5, accent: true },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 1.0 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 1.5 },
    ],
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 0.5 },
      { offset: 1.0, duration: 1.0 },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 0.75, accent: true },
      { offset: 0.75, duration: 0.25 },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 1.5, accent: true },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
  ],

  tight_funk: [
    [
      { offset: 0, duration: 0.25, accent: true },
      { offset: 0.25, duration: 0.25, ghostCandidate: true },
      { offset: 0.75, duration: 0.25 },
      { offset: 1.0, duration: 0.25, ghostCandidate: true },
      { offset: 1.5, duration: 0.25 },
      { offset: 2.0, duration: 0.25, accent: true },
      { offset: 2.25, duration: 0.25, ghostCandidate: true },
      { offset: 2.5, duration: 0.25 },
      { offset: 3.25, duration: 0.25 },
      { offset: 3.5, duration: 0.25, ghostCandidate: true },
    ],
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 0.25, ghostCandidate: true },
      { offset: 0.75, duration: 0.25 },
      { offset: 1.25, duration: 0.25 },
      { offset: 1.5, duration: 0.25, ghostCandidate: true },
      { offset: 2.0, duration: 0.25, accent: true },
      { offset: 2.5, duration: 0.25 },
      { offset: 2.75, duration: 0.25, ghostCandidate: true },
      { offset: 3.0, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 0.25, accent: true },
      { offset: 0.5, duration: 0.25 },
      { offset: 0.75, duration: 0.25, ghostCandidate: true },
      { offset: 1.0, duration: 0.25 },
      { offset: 1.25, duration: 0.25, ghostCandidate: true },
      { offset: 1.75, duration: 0.25 },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.75, duration: 0.25, ghostCandidate: true },
      { offset: 3.0, duration: 0.25 },
      { offset: 3.5, duration: 0.25 },
    ],
    [
      { offset: 0.25, duration: 0.25, ghostCandidate: true },
      { offset: 0.5, duration: 0.25 },
      { offset: 1.0, duration: 0.25 },
      { offset: 1.25, duration: 0.25, ghostCandidate: true },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 0.25, accent: true },
      { offset: 2.25, duration: 0.25, ghostCandidate: true },
      { offset: 2.75, duration: 0.25 },
      { offset: 3.25, duration: 0.25 },
      { offset: 3.75, duration: 0.25, ghostCandidate: true },
    ],
    [
      { offset: 0, duration: 0.25, accent: true },
      { offset: 0.25, duration: 0.25, ghostCandidate: true },
      { offset: 0.5, duration: 0.25 },
      { offset: 1.25, duration: 0.25 },
      { offset: 1.75, duration: 0.25, ghostCandidate: true },
      { offset: 2.0, duration: 0.25, accent: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 0.25, ghostCandidate: true },
      { offset: 3.5, duration: 0.25 },
    ],
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.75, duration: 0.25 },
      { offset: 1.0, duration: 0.25, ghostCandidate: true },
      { offset: 1.5, duration: 0.25 },
      { offset: 1.75, duration: 0.25 },
      { offset: 2.25, duration: 0.25, ghostCandidate: true },
      { offset: 2.5, duration: 0.25 },
      { offset: 3.0, duration: 0.25 },
      { offset: 3.25, duration: 0.25, ghostCandidate: true },
      { offset: 3.75, duration: 0.25 },
    ],
    [
      { offset: 0, duration: 0.25, accent: true },
      { offset: 0.5, duration: 0.25, ghostCandidate: true },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.25, ghostCandidate: true },
      { offset: 1.75, duration: 0.25 },
      { offset: 2.0, duration: 0.25, accent: true },
      { offset: 2.5, duration: 0.25 },
      { offset: 3.0, duration: 0.25, ghostCandidate: true },
      { offset: 3.25, duration: 0.25 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 0.25, accent: true },
      { offset: 0.25, duration: 0.25, ghostCandidate: true },
      { offset: 0.75, duration: 0.5 },
      { offset: 1.5, duration: 0.25, ghostCandidate: true },
      { offset: 2.0, duration: 0.25, accent: true },
      { offset: 2.25, duration: 0.25 },
      { offset: 2.75, duration: 0.25, ghostCandidate: true },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.75, duration: 0.25 },
    ],
  ],

  singing_rock: [
    [
      { offset: 0, duration: 1.5, accent: true, bendCandidate: true },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 1.0, accent: true },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 0.5 },
      { offset: 1.0, duration: 1.0, bendCandidate: true },
      { offset: 2.0, duration: 1.5, accent: true },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 1.0, accent: true },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 2.0, accent: true, bendCandidate: true },
    ],
    [
      { offset: 0.5, duration: 0.5 },
      { offset: 1.0, duration: 0.5 },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 1.0, accent: true, bendCandidate: true },
      { offset: 3.0, duration: 1.0 },
    ],
    [
      { offset: 0, duration: 0.75, accent: true },
      { offset: 0.75, duration: 0.25 },
      { offset: 1.0, duration: 1.0, bendCandidate: true },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 1.0 },
    ],
    [
      { offset: 0, duration: 2.0, accent: true, bendCandidate: true },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.5 },
      { offset: 3.0, duration: 0.5 },
      { offset: 3.5, duration: 0.5 },
    ],
    [
      { offset: 0, duration: 0.5, accent: true },
      { offset: 0.5, duration: 1.0, bendCandidate: true },
      { offset: 1.5, duration: 0.5 },
      { offset: 2.0, duration: 1.0, accent: true },
      { offset: 3.0, duration: 1.0 },
    ],
    [
      { offset: 0, duration: 1.0, accent: true, bendCandidate: true },
      { offset: 1.0, duration: 1.0 },
      { offset: 2.0, duration: 0.5, accent: true },
      { offset: 2.5, duration: 0.25 },
      { offset: 2.75, duration: 0.25 },
      { offset: 3.0, duration: 1.0 },
    ],
  ],
};

type ContourShape =
  | "ascending"
  | "descending"
  | "arch"
  | "valley"
  | "zigzag"
  | "pedal_leap"
  | "enclosure"
  | "motif_repeat";

const CONTOUR_SHAPES: readonly ContourShape[] = [
  "ascending",
  "descending",
  "arch",
  "valley",
  "zigzag",
  "pedal_leap",
  "enclosure",
  "motif_repeat",
];

// ---------------------------------------------------------------------------
// Scale & Playable Pitch Pool Selection
// ---------------------------------------------------------------------------

export function selectScaleForChordAndStyle(
  chord: ParsedChord,
  style: ImprovStyleId,
  rng: () => number,
): ScaleId {
  const compatibleIds = chord.compatibleScales.map((s) => s.id);
  const styleOrder = IMPROV_STYLE_PROFILES[style].preferredScaleOrder;

  // Prefer intersection of chord-compatible scales and style-preferred scales
  const matching = compatibleIds.filter((id) => styleOrder.includes(id));
  if (matching.length > 0) {
    // 70% top match, 30% second match for harmonic freshness
    if (matching.length > 1 && rng() < 0.3) {
      return matching[1]!;
    }
    return matching[0]!;
  }

  return compatibleIds[0] ?? "dorian";
}

function computePlayableMidiPool(
  allowedStrings: readonly number[],
  minFret: number,
  maxFret: number,
  tuning: readonly number[],
  capo: number,
): number[] {
  const midiSet = new Set<number>();
  for (const s of allowedStrings) {
    if (s < 1 || s > tuning.length) continue;
    for (let f = minFret; f <= maxFret; f += 1) {
      midiSet.add(stringFretToMidi(s, f, tuning, capo));
    }
  }
  return Array.from(midiSet).sort((a, b) => a - b);
}

function pickNearestMidi(
  candidates: readonly number[],
  targetMidi: number,
  rng: () => number,
  preferDistinctFrom?: number,
): number {
  if (candidates.length === 0) return targetMidi;
  const sorted = [...candidates].sort((a, b) => {
    const da = Math.abs(a - targetMidi);
    const db = Math.abs(b - targetMidi);
    return da - db;
  });

  const filtered =
    preferDistinctFrom !== undefined && sorted.length > 1
      ? sorted.filter((m) => m !== preferDistinctFrom)
      : sorted;

  const pool = filtered.length > 0 ? filtered : sorted;
  // Pick among the 2 closest pitches so lines stay voice-led yet varied
  const topCount = Math.min(pool.length, pool.length >= 2 && Math.abs(pool[1]! - targetMidi) <= 5 ? 2 : 1);
  return pool[Math.floor(rng() * topCount)]!;
}

function isStrongBeatPosition(
  beatInBar: number,
  absoluteBeat: number,
  span: ProgressionChordSpan,
): boolean {
  const nearBarBeat1 = Math.abs(beatInBar) < 0.05;
  const nearBarBeat3 = Math.abs(beatInBar - 2) < 0.05;
  const nearChordChange = Math.abs(absoluteBeat - span.startBeat) < 0.05;
  return nearBarBeat1 || nearBarBeat3 || nearChordChange;
}

function filterRhythmByDifficulty(
  cell: readonly RhythmSlot[],
  difficulty: number,
  rng: () => number,
): RhythmSlot[] {
  if (difficulty <= 1) {
    // Keep quarter / half / major 8th slots only (clean sparse phrasing)
    const sparse = cell.filter(
      (s, idx) => s.accent || idx === 0 || s.offset % 1 === 0 || (s.offset % 0.5 === 0 && rng() < 0.45),
    );
    return sparse.length >= 2 ? sparse : cell.slice(0, 3);
  }
  if (difficulty === 2) {
    const medium = cell.filter((s, idx) => s.accent || idx % 2 === 0 || rng() < 0.65);
    return medium.length >= 3 ? medium : [...cell];
  }
  if (difficulty >= 4) {
    // Add occasional extra pickup or 16th-note flourish on difficulty 4-5
    const enriched: RhythmSlot[] = [];
    for (let i = 0; i < cell.length; i += 1) {
      const slot = cell[i]!;
      if (
        difficulty === 5 &&
        slot.duration >= 0.75 &&
        !slot.bendCandidate &&
        rng() < 0.35
      ) {
        enriched.push({ ...slot, duration: 0.5 });
        enriched.push({
          offset: Number((slot.offset + 0.5).toFixed(4)),
          duration: Number((slot.duration - 0.5).toFixed(4)),
          legatoBurst: slot.legatoBurst,
        });
      } else {
        enriched.push(slot);
      }
    }
    return enriched;
  }
  return [...cell];
}

// ---------------------------------------------------------------------------
// Single Candidate Phrase Construction
// ---------------------------------------------------------------------------

interface CandidateBuildResult {
  notes: PhraseNoteDetail[];
  fingerprint: string;
  ngrams: string[];
  playabilityCost: number;
  positionShiftCount: number;
  scalesUsed: Map<number, ScaleId>;
}

function buildSingleCandidate(
  timeline: ProgressionTimeline,
  options: {
    style: ImprovStyleId;
    difficulty: number;
    tempoBpm: number;
    allowedStrings: readonly number[];
    minFret: number;
    maxFret: number;
    tuning: readonly number[];
    capo: number;
    barsToGenerate: number;
    seed: number;
    motifIdeator?: PhraseGeneratorOptions["motifIdeator"];
  },
): CandidateBuildResult {
  const rng = createPrng(options.seed);
  const playableMidiPool = computePlayableMidiPool(
    options.allowedStrings,
    options.minFret,
    options.maxFret,
    options.tuning,
    options.capo,
  );
  const minMidi = playableMidiPool[0] ?? 52;
  const maxMidi = playableMidiPool[playableMidiPool.length - 1] ?? 76;
  const midiSpan = Math.max(4, maxMidi - minMidi);

  const secPerBeat = 60 / Math.max(30, options.tempoBpm);
  const rhythmLibrary = STYLE_RHYTHM_CELLS[options.style];

  // Choose an overall starting register (low/mid/upper third of playable range)
  const registerOffset = rng() * 0.65 + 0.15;
  let cursorMidi = Math.round(minMidi + registerOffset * midiSpan);

  interface DraftNote {
    startBeat: number;
    durationBeats: number;
    midiPitch: number;
    chordSymbol: string;
    parsedChord: ParsedChord;
    scaleId: ScaleId;
    isStrongBeat: boolean;
    isChordTone: boolean;
    degreeLabel: string;
    slot: RhythmSlot;
    barIndex: number;
  }

  const drafts: DraftNote[] = [];
  const scalesUsed = new Map<number, ScaleId>();

  // Pick a distinct contour sequence per bar to guarantee rich melodic variety
  const baseContour = pickRandom(rng, CONTOUR_SHAPES);

  for (let barIdx = 0; barIdx < options.barsToGenerate; barIdx += 1) {
    const barStartBeat = barIdx * timeline.beatsPerBar;
    const rawCell = pickRandom(rng, rhythmLibrary);
    const barSlots = filterRhythmByDifficulty(rawCell, options.difficulty, rng);

    // Vary contour per bar (mix global shape with local variation)
    const barContour: ContourShape =
      rng() < 0.45 ? baseContour : pickRandom(rng, CONTOUR_SHAPES);

    // Optional Phase 2 LLM motif ideator seam
    const firstSpan =
      getChordSpanAtBeat(timeline, barStartBeat, true) ?? timeline.spans[0]!;
    const externalMotif = options.motifIdeator?.suggestMotif({
      style: options.style,
      chord: firstSpan.parsed,
      difficulty: options.difficulty,
      seed: options.seed + barIdx * 31,
    });

    // Optional breathing bar variation on longer progressions
    const skipLastSlot = options.style === "singing_rock" && barSlots.length > 3 && rng() < 0.25;
    const effectiveSlots = skipLastSlot ? barSlots.slice(0, -1) : barSlots;

    for (let sIdx = 0; sIdx < effectiveSlots.length; sIdx += 1) {
      const slot = effectiveSlots[sIdx]!;
      const absBeat = Number((barStartBeat + slot.offset).toFixed(4));
      const span = getChordSpanAtBeat(timeline, absBeat, true) ?? firstSpan;
      const chord = span.parsed;

      let scaleId = scalesUsed.get(span.index);
      if (!scaleId) {
        scaleId = selectScaleForChordAndStyle(chord, options.style, rng);
        scalesUsed.set(span.index, scaleId);
      }

      const scalePcs = new Set(
        resolveScalePitchClasses(chord.rootPitchClass, scaleId),
      );
      const chordTonePcs = new Set(chord.chordTonePitchClasses);
      const allChordPcs = new Set(chord.allPitchClasses);

      // Include blue note for rock/funk/blues styles
      if (
        (options.style === "singing_rock" || options.style === "tight_funk") &&
        rng() < 0.28
      ) {
        const bluePc = mod12(
          chord.rootPitchClass + SCALE_DEFINITIONS[scaleId].blueNoteInterval,
        );
        scalePcs.add(bluePc);
      }

      const strongBeat = isStrongBeatPosition(slot.offset, absBeat, span);

      // Build allowed pitch candidates inside the fret block & allowed strings
      const playableChordTones = playableMidiPool.filter((m) =>
        chordTonePcs.has(mod12(m)),
      );
      const playableAllChord = playableMidiPool.filter((m) =>
        allChordPcs.has(mod12(m)),
      );
      const playableScaleNotes = playableMidiPool.filter((m) =>
        scalePcs.has(mod12(m)),
      );

      // Compute melodic directional target based on contour shape
      const progress = effectiveSlots.length > 1 ? sIdx / (effectiveSlots.length - 1) : 0;
      let stepBias = 0;
      if (externalMotif && externalMotif.contourSteps.length > 0) {
        stepBias =
          externalMotif.contourSteps[sIdx % externalMotif.contourSteps.length]!;
      } else {
        switch (barContour) {
          case "ascending":
            stepBias = 2 + Math.floor(rng() * 3);
            break;
          case "descending":
            stepBias = -(2 + Math.floor(rng() * 3));
            break;
          case "arch":
            stepBias = progress < 0.55 ? 2 + Math.floor(rng() * 2) : -(2 + Math.floor(rng() * 2));
            break;
          case "valley":
            stepBias = progress < 0.5 ? -(2 + Math.floor(rng() * 2)) : 2 + Math.floor(rng() * 2);
            break;
          case "zigzag":
            stepBias = sIdx % 2 === 0 ? 3 + Math.floor(rng() * 3) : -(2 + Math.floor(rng() * 2));
            break;
          case "pedal_leap":
            stepBias = sIdx % 2 === 0 ? 0 : (rng() < 0.5 ? 5 : -5);
            break;
          case "enclosure":
            stepBias = sIdx % 3 === 0 ? 1 : sIdx % 3 === 1 ? -2 : 1;
            break;
          case "motif_repeat":
            stepBias = sIdx % 2 === 0 ? 2 : 3;
            break;
        }
      }

      // Gently nudge cursor back toward center of playable range near edges
      if (cursorMidi >= maxMidi - 2 && stepBias > 0) stepBias = -Math.abs(stepBias);
      if (cursorMidi <= minMidi + 2 && stepBias < 0) stepBias = Math.abs(stepBias);

      const targetMidi = Math.max(minMidi, Math.min(maxMidi, cursorMidi + stepBias));

      let chosenMidi: number;
      if (strongBeat) {
        // Strong beats MUST target chord tones (prioritizing guide tones 3rd/7th & root/5th)
        const guideTones = playableChordTones.filter((m) => {
          const info = chord.toneRoleMap[mod12(m)];
          return info?.role === "third" || info?.role === "seventh";
        });
        const primaryPool =
          (options.style === "smooth_jazz" || options.style === "fusion_legato") &&
          guideTones.length > 0 &&
          rng() < 0.65
            ? guideTones
            : playableChordTones.length > 0
              ? playableChordTones
              : playableAllChord.length > 0
                ? playableAllChord
                : playableMidiPool;

        chosenMidi = pickNearestMidi(primaryPool, targetMidi, rng, cursorMidi);
      } else {
        // Weak beats: scale tones, fusion extensions, or jazz chromatic approach tones
        const isLastBeforeStrong =
          sIdx + 1 < effectiveSlots.length &&
          isStrongBeatPosition(
            effectiveSlots[sIdx + 1]!.offset,
            barStartBeat + effectiveSlots[sIdx + 1]!.offset,
            span,
          );

        if (
          options.style === "smooth_jazz" &&
          isLastBeforeStrong &&
          playableChordTones.length > 0 &&
          rng() < 0.55
        ) {
          // Chromatic half-step approach from below or above a chord tone
          const targetCT = pickNearestMidi(playableChordTones, targetMidi, rng);
          const approach = rng() < 0.65 ? targetCT - 1 : targetCT + 1;
          chosenMidi = playableMidiPool.includes(approach)
            ? approach
            : pickNearestMidi(playableScaleNotes, targetMidi, rng, cursorMidi);
        } else {
          const pool =
            playableScaleNotes.length > 0 ? playableScaleNotes : playableMidiPool;
          chosenMidi = pickNearestMidi(
            pool,
            targetMidi,
            rng,
            options.style === "tight_funk" && rng() < 0.25 ? undefined : cursorMidi,
          );
        }
      }

      // Clamp note duration so it never overlaps the next slot in the bar
      const nextSlotOffset =
        sIdx + 1 < effectiveSlots.length
          ? effectiveSlots[sIdx + 1]!.offset
          : timeline.beatsPerBar;
      const maxDur = Math.max(0.125, Number((nextSlotOffset - slot.offset).toFixed(4)));
      const clampedDuration = Math.min(slot.duration, maxDur);

      const pc = mod12(chosenMidi);
      const roleInfo = chord.toneRoleMap[pc];
      const isChordTone = chordTonePcs.has(pc) || allChordPcs.has(pc);
      const degreeLabel =
        roleInfo?.degreeLabel ??
        computeRelativeDegreeLabel(chord.rootPitchClass, pc);

      drafts.push({
        startBeat: absBeat,
        durationBeats: clampedDuration,
        midiPitch: chosenMidi,
        chordSymbol: chord.symbol,
        parsedChord: chord,
        scaleId,
        isStrongBeat: strongBeat,
        isChordTone,
        degreeLabel,
        slot,
        barIndex: barIdx,
      });

      cursorMidi = chosenMidi;
    }
  }

  // Route through the Viterbi playability solver with strict allowedStrings & fretBlock
  const solverInputs: PlayabilityNoteInput[] = drafts.map((d, idx) => ({
    id: `p-${idx + 1}`,
    midiPitch: d.midiPitch,
    startTimeSec: d.startBeat * secPerBeat,
    durationSec: d.durationBeats * secPerBeat,
    confidence: 0.96,
    articulationHint: d.slot.legatoBurst ? "hammer_on" : "picked",
  }));

  const preferredAnchor = Math.max(
    1,
    Math.min(
      options.maxFret,
      Math.round((options.minFret + options.maxFret) / 2) - 1,
    ),
  );

  const solved = solvePlayability(solverInputs, {
    tuning: options.tuning,
    capo: options.capo,
    minFret: options.minFret,
    maxFret: options.maxFret,
    allowedStrings: options.allowedStrings,
    preferredAnchorFret: preferredAnchor,
    weights:
      options.style === "fusion_legato"
        ? { sameStringStepBonus: -0.95, handShiftCost: 2.1 }
        : options.style === "tight_funk"
          ? { sameBoxBonus: -0.8, stringSkipPenalty: 1.4 }
          : undefined,
  });

  // Apply idiomatic style-specific articulations respecting physical guitar geometry
  const finalNotes: PhraseNoteDetail[] = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i]!;
    const assigned = solved.assignments[i]!;
    const prevNote = i > 0 ? finalNotes[i - 1]! : null;
    const techniques: Technique[] = [];
    let bendSemitones: number | undefined;
    let finalFret = assigned.fret;
    let finalMidi = assigned.midiPitch;
    let rightFinger = assigned.rightFinger;

    if (options.style === "fusion_legato") {
      if (
        prevNote &&
        prevNote.string === assigned.string &&
        assigned.fret !== prevNote.fret &&
        Math.abs(assigned.fret - prevNote.fret) <= 4
      ) {
        const tech: Technique =
          assigned.fret > prevNote.fret ? "hammer_on" : "pull_off";
        techniques.push(tech);
        rightFinger = undefined;
      } else if (
        prevNote &&
        prevNote.string === assigned.string &&
        Math.abs(assigned.fret - prevNote.fret) > 4
      ) {
        techniques.push("slide");
      }
      if (draft.durationBeats >= 0.75 && rng() < 0.6) {
        techniques.push("vibrato");
      }
    } else if (options.style === "smooth_jazz") {
      if (
        prevNote &&
        prevNote.string === assigned.string &&
        Math.abs(assigned.fret - prevNote.fret) >= 1 &&
        Math.abs(assigned.fret - prevNote.fret) <= 3 &&
        rng() < 0.45
      ) {
        techniques.push(assigned.fret > prevNote.fret ? "hammer_on" : "pull_off");
        rightFinger = undefined;
      } else if (
        prevNote &&
        prevNote.string === assigned.string &&
        Math.abs(assigned.fret - prevNote.fret) >= 2 &&
        rng() < 0.4
      ) {
        techniques.push("slide");
      }
      if (draft.durationBeats >= 1.0 && draft.isChordTone) {
        techniques.push("vibrato");
      }
    } else if (options.style === "tight_funk") {
      if (draft.slot.ghostCandidate && !draft.isStrongBeat) {
        techniques.push(rng() < 0.6 ? "palm_mute" : "ghost");
      } else if (!draft.isStrongBeat && draft.durationBeats <= 0.25 && rng() < 0.45) {
        techniques.push("palm_mute");
      } else if (
        prevNote &&
        prevNote.string === assigned.string &&
        Math.abs(assigned.fret - prevNote.fret) === 1 &&
        rng() < 0.4
      ) {
        techniques.push("slide");
      }
    } else if (options.style === "singing_rock") {
      // Singing bends: pre-bend fret sits 1 or 2 semitones below target chord tone
      // while staying strictly inside [minFret, maxFret] and on strings 1-3 (where guitar bends sing best)
      const canBendHere =
        draft.slot.bendCandidate &&
        assigned.string <= 3 &&
        assigned.fret - 2 >= Math.max(2, options.minFret);

      if (canBendHere && rng() < 0.85) {
        const semi = assigned.fret - 2 >= options.minFret && rng() < 0.75 ? 2 : 1;
        finalFret = assigned.fret - semi;
        finalMidi = stringFretToMidi(
          assigned.string,
          finalFret,
          options.tuning,
          options.capo,
        );
        techniques.push("bend");
        bendSemitones = semi;
        if (draft.durationBeats >= 1.0) {
          techniques.push("vibrato");
        }
      } else if (draft.durationBeats >= 1.0 && rng() < 0.7) {
        techniques.push("vibrato");
      } else if (
        prevNote &&
        prevNote.string === assigned.string &&
        Math.abs(assigned.fret - prevNote.fret) >= 2 &&
        rng() < 0.45
      ) {
        techniques.push("slide");
      } else if (!draft.isStrongBeat && draft.durationBeats <= 0.5 && rng() < 0.25) {
        techniques.push("grace");
      }
    }

    finalNotes.push({
      id: `improv-n-${i + 1}`,
      startBeat: draft.startBeat,
      startTime: Number((draft.startBeat * secPerBeat).toFixed(4)),
      durationBeats: draft.durationBeats,
      string: assigned.string,
      fret: finalFret,
      midiPitch: finalMidi,
      techniques,
      ...(bendSemitones !== undefined ? { bendSemitones } : {}),
      ...(assigned.leftFinger !== undefined ? { leftFinger: assigned.leftFinger } : {}),
      ...(rightFinger !== undefined ? { rightFinger } : {}),
      fingeringSource: "inferred",
      confidence: 0.96,
      chordSymbol: draft.chordSymbol,
      scaleId: draft.scaleId,
      isStrongBeat: draft.isStrongBeat,
      isChordTone: draft.isChordTone,
      degreeLabel: draft.degreeLabel,
    });
  }

  // Ensure every style has at least one idiomatic articulation present
  ensureSignatureArticulation(finalNotes, options.style, options.minFret, options.tuning, options.capo);

  const fp = computePhraseFingerprint(finalNotes);

  return {
    notes: finalNotes,
    fingerprint: fp.fingerprint,
    ngrams: fp.ngrams,
    playabilityCost: solved.totalCost,
    positionShiftCount: solved.positionShiftCount,
    scalesUsed,
  };
}

function ensureSignatureArticulation(
  notes: PhraseNoteDetail[],
  style: ImprovStyleId,
  minFret: number,
  tuning: readonly number[],
  capo: number,
): void {
  if (notes.length === 0) return;

  if (style === "tight_funk") {
    const hasFunkArt = notes.some(
      (n) => n.techniques.includes("palm_mute") || n.techniques.includes("ghost"),
    );
    if (!hasFunkArt) {
      const target = notes.find((n) => !n.isStrongBeat) ?? notes[0]!;
      target.techniques = [...target.techniques, "palm_mute"];
    }
  } else if (style === "fusion_legato") {
    const hasLegato = notes.some(
      (n) =>
        n.techniques.includes("hammer_on") ||
        n.techniques.includes("pull_off") ||
        n.techniques.includes("slide"),
    );
    if (!hasLegato && notes.length >= 2) {
      for (let i = 1; i < notes.length; i += 1) {
        const prev = notes[i - 1]!;
        const curr = notes[i]!;
        if (prev.string === curr.string && prev.fret !== curr.fret) {
          curr.techniques = [
            ...curr.techniques,
            curr.fret > prev.fret ? "hammer_on" : "pull_off",
          ];
          return;
        }
      }
      notes[1]!.techniques = [...notes[1]!.techniques, "slide"];
    }
  } else if (style === "singing_rock") {
    const hasExpressive = notes.some(
      (n) => n.techniques.includes("bend") || n.techniques.includes("vibrato"),
    );
    if (!hasExpressive) {
      const bendable = notes.find(
        (n) => n.durationBeats >= 0.75 && n.fret - 2 >= Math.max(1, minFret),
      );
      if (bendable) {
        bendable.fret -= 2;
        bendable.midiPitch = stringFretToMidi(bendable.string, bendable.fret, tuning, capo);
        bendable.techniques = [...bendable.techniques, "bend", "vibrato"];
        bendable.bendSemitones = 2;
      } else {
        const longest = [...notes].sort((a, b) => b.durationBeats - a.durationBeats)[0]!;
        longest.techniques = [...longest.techniques, "vibrato"];
      }
    }
  } else if (style === "smooth_jazz") {
    const hasJazzArt = notes.some(
      (n) =>
        n.techniques.includes("vibrato") ||
        n.techniques.includes("slide") ||
        n.techniques.includes("hammer_on") ||
        n.techniques.includes("pull_off"),
    );
    if (!hasJazzArt) {
      const longest = [...notes].sort((a, b) => b.durationBeats - a.durationBeats)[0]!;
      longest.techniques = [...longest.techniques, "vibrato"];
    }
  }
}

function computeRelativeDegreeLabel(rootPc: number, notePc: number): string {
  const iv = mod12(notePc - rootPc);
  const labels = ["R", "b9", "9", "b3", "3", "11", "b5", "5", "b13", "6", "b7", "7"] as const;
  return labels[iv] ?? "R";
}

// ---------------------------------------------------------------------------
// Public Phrase Generator Entrypoint
// ---------------------------------------------------------------------------

/**
 * Generate a fresh, playable, style-aware improvisation phrase over any
 * Progression with variety fingerprinting & near-duplicate rejection.
 */
export function generateImprovPhrase(
  options: PhraseGeneratorOptions,
): GeneratedPhrase {
  const tuning = options.tuning ?? STANDARD_GUITAR_TUNING;
  const capo = Math.max(0, Math.min(MAX_FRET - 1, Math.floor(options.capo ?? 0)));
  const minFret = Math.max(MIN_FRET, Math.min(MAX_FRET - 1, Math.floor(options.fretBlock.minFret)));
  const maxFret = Math.max(minFret + 1, Math.min(MAX_FRET, Math.floor(options.fretBlock.maxFret)));
  const difficulty = Math.max(1, Math.min(5, Math.round(options.difficulty)));
  const tempoBpm = Math.max(40, Math.min(260, Math.round(options.tempoBpm)));

  const allowedStrings = Array.from(
    new Set(
      (options.allowedStrings.length > 0 ? options.allowedStrings : [1, 2, 3, 4]).filter(
        (s) => s >= 1 && s <= tuning.length,
      ),
    ),
  ).sort((a, b) => a - b);

  const timeline = flattenProgressionTimeline(options.progression, tempoBpm, 4);
  const barsToGenerate = Math.max(
    1,
    Math.min(options.maxBars ?? timeline.totalBars, timeline.totalBars),
  );

  const baseSeed = normalizeSeed(options.seed);
  const recentFingerprints = options.recentFingerprints ?? [];
  const dupThreshold = options.duplicateSimilarityThreshold ?? 0.45;
  const maxAttempts = Math.max(1, options.maxRerollAttempts ?? 16);

  let bestCandidate: CandidateBuildResult | null = null;
  let bestSimilarity = Infinity;
  let chosenSeed = baseSeed;
  let rerollCount = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    // Deterministic stride so each re-roll explores a genuinely distinct phrase
    const attemptSeed = (baseSeed + attempt * 7919) % 2147483647 || 1;
    const candidate = buildSingleCandidate(timeline, {
      style: options.style,
      difficulty,
      tempoBpm,
      allowedStrings,
      minFret,
      maxFret,
      tuning,
      capo,
      barsToGenerate,
      seed: attemptSeed,
      motifIdeator: options.motifIdeator,
    });

    const dupCheck = evaluateNearDuplicate(
      candidate.fingerprint,
      recentFingerprints,
      dupThreshold,
    );

    if (dupCheck.maxSimilarity < bestSimilarity) {
      bestSimilarity = dupCheck.maxSimilarity;
      bestCandidate = candidate;
      chosenSeed = attemptSeed;
    }

    if (!dupCheck.isDuplicate) {
      rerollCount = attempt;
      break;
    }
    rerollCount = attempt + 1;
  }

  const chosen = bestCandidate!;
  const positionLabel = options.fretBlock.label ?? `Frets ${minFret}–${maxFret}`;
  const styleProfile = IMPROV_STYLE_PROFILES[options.style];

  // Build contextual coaching tips tied directly to this progression + phrase
  const coachingTips = buildCoachingTips({
    timeline,
    style: options.style,
    positionLabel,
    notes: chosen.notes,
    scalesUsed: chosen.scalesUsed,
    barsToGenerate,
  });

  // Build synced LessonDocument for AlphaTabPlayer & Fretboard
  const secPerBeat = 60 / tempoBpm;
  const beats: TempoBeat[] = [];
  for (let bar = 1; bar <= barsToGenerate; bar += 1) {
    for (let beat = 1; beat <= 4; beat += 1) {
      const idx = (bar - 1) * 4 + (beat - 1);
      beats.push({
        time: Number((idx * secPerBeat).toFixed(4)),
        bar,
        beat,
      });
    }
  }

  const cues: PracticeCue[] = [];
  const seenBars = new Set<number>();
  for (const span of timeline.spans) {
    if (span.barNumber > barsToGenerate) break;
    if (seenBars.has(span.barNumber)) continue;
    seenBars.add(span.barNumber);
    const scaleId = chosen.scalesUsed.get(span.index) ?? span.parsed.compatibleScales[0]?.id ?? "dorian";
    const scaleName = SCALE_DEFINITIONS[scaleId].name;
    cues.push({
      time: span.startTimeSec,
      bar: span.barNumber,
      text: `${span.symbol} · ${span.parsed.root} ${scaleName}`,
    });
  }

  const phraseId = `phrase-${options.progression.id}-${options.style}-${chosenSeed}`;
  const lessonDocument: LessonDocument = {
    version: "1.0",
    id: phraseId,
    songId: options.progression.id,
    title: `${options.progression.name} — ${styleProfile.label} (${positionLabel})`,
    source: "local",
    tuning: [...tuning],
    capo,
    tempoMap: {
      bpmEstimate: tempoBpm,
      timeSignature: [4, 4],
      beats,
    },
    sections: [
      {
        id: `${phraseId}-sec-1`,
        name: `${styleProfile.shortLabel} · ${options.progression.key}`,
        startTime: 0,
        endTime: Number((barsToGenerate * 4 * secPerBeat).toFixed(4)),
      },
    ],
    cues,
    notes: chosen.notes.map((n) => ({
      id: n.id,
      startBeat: n.startBeat,
      startTime: n.startTime,
      durationBeats: n.durationBeats,
      string: n.string,
      fret: n.fret,
      midiPitch: n.midiPitch,
      techniques: n.techniques,
      ...(n.bendSemitones !== undefined ? { bendSemitones: n.bendSemitones } : {}),
      ...(n.leftFinger !== undefined ? { leftFinger: n.leftFinger } : {}),
      ...(n.rightFinger !== undefined ? { rightFinger: n.rightFinger } : {}),
      fingeringSource: n.fingeringSource,
      confidence: n.confidence,
    })),
  };

  // Compute objective phrase quality metrics
  const strongBeatNotes = chosen.notes.filter((n) => n.isStrongBeat);
  const strongBeatHits = strongBeatNotes.filter((n) => n.isChordTone).length;
  const articulationCount = chosen.notes.filter((n) => n.techniques.length > 0).length;
  const uniquePcs = new Set(chosen.notes.map((n) => mod12(n.midiPitch))).size;

  return {
    id: phraseId,
    seed: chosenSeed,
    progressionId: options.progression.id,
    progressionName: options.progression.name,
    style: options.style,
    difficulty,
    tempoBpm,
    positionLabel,
    fretBlock: { minFret, maxFret },
    allowedStrings,
    notes: chosen.notes,
    lessonDocument,
    fingerprint: chosen.fingerprint,
    ngramTokens: chosen.ngrams,
    coachingTips,
    metrics: {
      noteCount: chosen.notes.length,
      strongBeatNoteCount: strongBeatNotes.length,
      strongBeatChordToneHits: strongBeatHits,
      strongBeatChordToneRatio:
        strongBeatNotes.length > 0
          ? Number((strongBeatHits / strongBeatNotes.length).toFixed(3))
          : 1,
      articulationCount,
      uniquePitchClasses: uniquePcs,
      playabilityCost: chosen.playabilityCost,
      positionShiftCount: chosen.positionShiftCount,
      rerollCount,
      maxSimilarityToRecent: Number(
        (Number.isFinite(bestSimilarity) ? bestSimilarity : 0).toFixed(3),
      ),
    },
    createdAt: new Date().toISOString(),
  };
}

function buildCoachingTips(params: {
  timeline: ProgressionTimeline;
  style: ImprovStyleId;
  positionLabel: string;
  notes: readonly PhraseNoteDetail[];
  scalesUsed: Map<number, ScaleId>;
  barsToGenerate: number;
}): string[] {
  const tips: string[] = [];
  const profile = IMPROV_STYLE_PROFILES[params.style];
  tips.push(profile.signatureCue);

  // Highlight first chord + scale target
  const firstSpan = params.timeline.spans[0];
  if (firstSpan) {
    const scaleId =
      params.scalesUsed.get(firstSpan.index) ??
      firstSpan.parsed.compatibleScales[0]?.id ??
      "dorian";
    const thirdOrSeventh = firstSpan.parsed.degrees
      .filter((d) => d.role === "third" || d.role === "seventh")
      .map((d) => `${pitchClassToName(d.pitchClass)} (${d.degreeLabel})`)
      .join(" & ");
    tips.push(
      `Over ${firstSpan.symbol}, anchor ${firstSpan.parsed.root} ${SCALE_DEFINITIONS[scaleId].name} in ${params.positionLabel}${thirdOrSeventh ? ` — land on ${thirdOrSeventh} on strong beats.` : "."}`,
    );
  }

  // Highlight a specific expressive moment in the generated phrase
  const bendNote = params.notes.find((n) => n.techniques.includes("bend"));
  if (bendNote) {
    const targetName = midiToNoteName(
      bendNote.midiPitch + (bendNote.bendSemitones ?? 2),
    );
    tips.push(
      `Bar ${Math.floor(bendNote.startBeat / 4) + 1}: bend S${bendNote.string}/F${bendNote.fret} up ${bendNote.bendSemitones === 1 ? "½-step" : "whole-step"} cleanly to ${targetName}.`,
    );
  } else {
    const alteredSpan = params.timeline.spans.find(
      (s) => s.barNumber <= params.barsToGenerate && s.parsed.isAltered,
    );
    if (alteredSpan) {
      tips.push(
        `Bar ${alteredSpan.barNumber} (${alteredSpan.symbol}): lean into altered tensions (b9/#9/#11) before resolving down by half-step into the next chord.`,
      );
    }
  }

  return tips;
}

// ---------------------------------------------------------------------------
// Deterministic Shareable Seed/State URL Codec
// ---------------------------------------------------------------------------

const VALID_STYLES = new Set<ImprovStyleId>([
  "fusion_legato",
  "smooth_jazz",
  "tight_funk",
  "singing_rock",
]);

/**
 * Encode improv trainer settings + deterministic seed into compact URL search params.
 */
export function encodeImprovShareParams(state: ImprovShareState): string {
  const params = new URLSearchParams();
  params.set("prog", state.progressionId);
  params.set("style", state.style);
  params.set("diff", String(Math.max(1, Math.min(5, Math.round(state.difficulty)))));
  params.set("bpm", String(Math.max(40, Math.min(260, Math.round(state.tempoBpm)))));
  params.set("block", `${Math.max(0, state.minFret)}-${Math.min(24, state.maxFret)}`);
  params.set("strings", state.allowedStrings.join(","));
  params.set("seed", String(normalizeSeed(state.seed)));
  return params.toString();
}

/**
 * Decode shareable URL query params into partial validated improv state.
 */
export function decodeImprovShareParams(
  query: string | URLSearchParams,
): Partial<ImprovShareState> {
  const params =
    typeof query === "string"
      ? new URLSearchParams(query.startsWith("?") ? query.slice(1) : query)
      : query;

  const result: Partial<ImprovShareState> = {};

  const prog = params.get("prog")?.trim();
  if (prog) result.progressionId = prog;

  const styleRaw = params.get("style")?.trim() as ImprovStyleId | undefined;
  if (styleRaw && VALID_STYLES.has(styleRaw)) {
    result.style = styleRaw;
  }

  const diffRaw = Number(params.get("diff"));
  if (Number.isFinite(diffRaw) && diffRaw >= 1 && diffRaw <= 5) {
    result.difficulty = Math.round(diffRaw);
  }

  const bpmRaw = Number(params.get("bpm"));
  if (Number.isFinite(bpmRaw) && bpmRaw >= 40 && bpmRaw <= 260) {
    result.tempoBpm = Math.round(bpmRaw);
  }

  const blockRaw = params.get("block")?.trim();
  if (blockRaw) {
    const match = /^(\d{1,2})-(\d{1,2})$/.exec(blockRaw);
    if (match) {
      const lo = Math.max(0, Math.min(23, Number(match[1])));
      const hi = Math.max(lo + 1, Math.min(24, Number(match[2])));
      result.minFret = lo;
      result.maxFret = hi;
    }
  }

  const stringsRaw = params.get("strings")?.trim();
  if (stringsRaw) {
    const parsedStrings = stringsRaw
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 6);
    if (parsedStrings.length > 0) {
      result.allowedStrings = Array.from(new Set(parsedStrings)).sort((a, b) => a - b);
    }
  }

  const seedRaw = params.get("seed")?.trim();
  if (seedRaw) {
    result.seed = normalizeSeed(seedRaw);
  }

  return result;
}
