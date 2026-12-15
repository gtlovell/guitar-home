/**
 * Core improvisation domain types, style metadata, fret position blocks, and
 * Phase 2 LLM motif-ideation seam (M7: LOV-273 & LOV-274).
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import type { LessonDocument, LessonNote } from "../schema/lesson";
import type { ImprovStyleId, ProgressionRecord } from "../theory/progressions";
import type { ParsedChord, ScaleId } from "../theory/chords";

export interface FretPositionBlock {
  id: string;
  label: string;
  minFret: number;
  maxFret: number;
}

export const FRET_POSITION_BLOCKS: readonly FretPositionBlock[] = [
  { id: "open-5", label: "Open–5", minFret: 0, maxFret: 5 },
  { id: "frets-5-9", label: "Frets 5–9", minFret: 5, maxFret: 9 },
  { id: "frets-7-12", label: "Frets 7–12", minFret: 7, maxFret: 12 },
  { id: "frets-10-15", label: "Frets 10–15", minFret: 10, maxFret: 15 },
  { id: "frets-12-17", label: "Frets 12–17", minFret: 12, maxFret: 17 },
  { id: "frets-0-22", label: "Full Neck (0–22)", minFret: 0, maxFret: 22 },
] as const;

export interface ImprovStyleProfile {
  id: ImprovStyleId;
  label: string;
  shortLabel: string;
  description: string;
  preferredStrings: readonly number[];
  defaultBpm: number;
  swingRatio: number; // 0.5 = straight, 0.58-0.64 = swing
  preferredScaleOrder: readonly ScaleId[];
  signatureCue: string;
}

export const IMPROV_STYLE_PROFILES: Record<ImprovStyleId, ImprovStyleProfile> = {
  fusion_legato: {
    id: "fusion_legato",
    label: "Fusion Legato",
    shortLabel: "Fusion",
    description:
      "Fluid 3-note-per-string hammer-on/pull-off bursts, slides, and upper-extension targets (9, #11, 13).",
    preferredStrings: [1, 2, 3, 4],
    defaultBpm: 114,
    swingRatio: 0.5,
    preferredScaleOrder: ["dorian", "lydian", "lydian_dominant", "altered", "melodic_minor"],
    signatureCue:
      "Use a light pick attack on string changes and let hammer-ons/pull-offs stay even in volume.",
  },
  smooth_jazz: {
    id: "smooth_jazz",
    label: "Smooth Jazz",
    shortLabel: "Smooth Jazz",
    description:
      "Melodic 8th-note lines with chromatic guide-tone approaches resolving to 3rds and 7ths on strong beats.",
    preferredStrings: [1, 2, 3, 4],
    defaultBpm: 108,
    swingRatio: 0.56,
    preferredScaleOrder: ["dorian", "mixolydian", "lydian", "ionian", "altered"],
    signatureCue:
      "Voice-lead into the 3rd or 7th of each incoming chord; keep vibrato narrow and singing.",
  },
  tight_funk: {
    id: "tight_funk",
    label: "Tight Session Funk",
    shortLabel: "Funk",
    description:
      "Syncopated 16th-note pocket cells with palm-muted scratches, ghost notes, and crisp Dorian/pentatonic stabs.",
    preferredStrings: [1, 2, 3, 4],
    defaultBpm: 106,
    swingRatio: 0.52,
    preferredScaleOrder: ["dorian", "mixolydian", "minor_pentatonic", "blues"],
    signatureCue:
      "Keep the right hand moving in a steady 16th pendulum; mute ghosted strokes cleanly at the bridge.",
  },
  singing_rock: {
    id: "singing_rock",
    label: "Singing Rock Bends",
    shortLabel: "Singing Rock",
    description:
      "Vocal phrasing with whole- and half-step bends into chord tones, grace-note slides, and sustained vibrato.",
    preferredStrings: [1, 2, 3],
    defaultBpm: 92,
    swingRatio: 0.5,
    preferredScaleOrder: ["minor_pentatonic", "blues", "dorian", "major_pentatonic", "mixolydian"],
    signatureCue:
      "Hear the target pitch before bending, lock into pitch cleanly, then blossom into 5–6 Hz vibrato.",
  },
};

export const IMPROV_STYLE_LIST: readonly ImprovStyleProfile[] = [
  IMPROV_STYLE_PROFILES.fusion_legato,
  IMPROV_STYLE_PROFILES.smooth_jazz,
  IMPROV_STYLE_PROFILES.tight_funk,
  IMPROV_STYLE_PROFILES.singing_rock,
];

/**
 * Clean Phase 2 seam: an optional external/LLM motif ideator can suggest raw contour
 * seeds (relative scale-degree steps & rhythm slots) that are ALWAYS constrained,
 * voice-led, and validated by the local pure-TS rule engine & playability solver.
 */
export interface MotifSuggestion {
  contourSteps: readonly number[];
  rhythmBeats?: readonly number[];
  cueHint?: string;
}

export interface MotifIdeator {
  suggestMotif(context: {
    style: ImprovStyleId;
    chord: ParsedChord;
    difficulty: number;
    seed: number;
  }): MotifSuggestion | null;
}

export interface PhraseGeneratorOptions {
  progression: Pick<ProgressionRecord, "id" | "name" | "key" | "bars_json" | "style">;
  style: ImprovStyleId;
  difficulty: number; // 1..5
  tempoBpm: number;
  allowedStrings: readonly number[]; // subset of [1,2,3,4,5,6]
  fretBlock: { minFret: number; maxFret: number; label?: string };
  seed?: number | string;
  /** Recent phrase fingerprints to reject near-duplicates against. */
  recentFingerprints?: readonly string[];
  /** Similarity threshold above which a phrase is rejected as near-duplicate (default 0.48). */
  duplicateSimilarityThreshold?: number;
  /** Maximum deterministic re-roll attempts to avoid near-duplicates (default 14). */
  maxRerollAttempts?: number;
  tuning?: readonly number[];
  capo?: number;
  /** Optional cap on bars generated (defaults to progression bar count, max 12). */
  maxBars?: number;
  /** Optional Phase 2 seam for motif ideation validated by the rule engine. */
  motifIdeator?: MotifIdeator;
}

export interface PhraseNoteDetail extends LessonNote {
  chordSymbol: string;
  scaleId: ScaleId;
  isStrongBeat: boolean;
  isChordTone: boolean;
  degreeLabel: string;
}

export interface PhraseQualityMetrics {
  noteCount: number;
  strongBeatNoteCount: number;
  strongBeatChordToneHits: number;
  strongBeatChordToneRatio: number;
  articulationCount: number;
  uniquePitchClasses: number;
  playabilityCost: number;
  positionShiftCount: number;
  rerollCount: number;
  maxSimilarityToRecent: number;
}

export interface GeneratedPhrase {
  id: string;
  seed: number;
  progressionId: string;
  progressionName: string;
  style: ImprovStyleId;
  difficulty: number;
  tempoBpm: number;
  positionLabel: string;
  fretBlock: { minFret: number; maxFret: number };
  allowedStrings: number[];
  notes: PhraseNoteDetail[];
  lessonDocument: LessonDocument;
  fingerprint: string;
  ngramTokens: string[];
  coachingTips: string[];
  metrics: PhraseQualityMetrics;
  createdAt: string;
}

export interface ImprovShareState {
  progressionId: string;
  style: ImprovStyleId;
  difficulty: number;
  tempoBpm: number;
  minFret: number;
  maxFret: number;
  allowedStrings: number[];
  seed: number;
}
