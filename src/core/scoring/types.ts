/**
 * Shared types for pure-TS Attempt scoring and M6 technique drill diagnostics.
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import type { NoteArticulation } from "../analysis/legato-analyzer";
import type { AttemptScore, NoteResult } from "../schema/entities";
import type { Technique } from "../schema/lesson";
import type { ScoringConfig } from "./config";

export interface ExpectedNote {
  id: string;
  /** Expected onset time on the take timeline in seconds. */
  expectedTimeSec: number;
  /** Expected sounding duration in seconds. */
  durationSec: number;
  /** Expected starting MIDI pitch (or steady pitch for non-bend notes). */
  midiPitch: number;
  /** Guitar string (1 = high e .. 6 = low E). */
  string: number;
  /** Fret number (0..24). */
  fret: number;
  /** Optional articulations / techniques expected on this note. */
  techniques?: readonly Technique[];
  /** Target upward bend excursion in semitones (1 = half, 2 = whole, 3 = 1.5). */
  bendSemitones?: number;
  /** Whether a smooth bend release back to start pitch is expected. */
  expectRelease?: boolean;
  /** Expected articulation for legato checks. */
  expectedArticulation?: NoteArticulation;
  /** Optional chord-tone / strong-beat markers for musical targeting metrics. */
  isChordTone?: boolean;
  isStrongBeat?: boolean;
  /** Optional musical position metadata for UI overlays. */
  bar?: number;
  beat?: number;
  /** True if this onset falls inside a gap-click silent bar. */
  isGapMuted?: boolean;
}

export type NoteEvaluationStatus =
  | "hit"
  | "sharp"
  | "flat"
  | "early"
  | "late"
  | "missed"
  | "low_confidence";

export interface EvaluatedNoteResult {
  /** Persisted DB entity matching NoteResultSchema. */
  noteResult: NoteResult;
  status: NoteEvaluationStatus;
  string: number;
  fret: number;
  expectedMidi: number;
  expectedNoteName: string;
  detectedNoteName: string | null;
  expectedTimeSec: number;
  detectedTimeSec: number | null;
  articulation: NoteArticulation | null;
  rmsDb: number | null;
  isLowConfidence: boolean;
  isBendNote: boolean;
  bendPeakCentsError: number | null;
  bar?: number;
  beat?: number;
  isGapMuted?: boolean;
}

export type TimingBiasClassification = "rushing" | "in_pocket" | "dragging";

export interface TimingHistogramBucket {
  id: string;
  label: string;
  minMs: number;
  maxMs: number;
  count: number;
  isPocket: boolean;
}

export interface AttemptScoringStats {
  totalExpected: number;
  detectedCount: number;
  hitCount: number;
  missedCount: number;
  lowConfidenceCount: number;
  pitchScoredCount: number;
  timingScoredCount: number;
  timingBiasLabel: TimingBiasClassification;
  timingWithinTarget: boolean;
  appliedLatencyMs: number;
}

export interface SkillSnapshotPoint {
  skill: string;
  value: number;
}

export interface AttemptScoringSummary {
  attemptId: string;
  score: AttemptScore;
  noteResults: NoteResult[];
  evaluatedNotes: EvaluatedNoteResult[];
  skillSnapshots: SkillSnapshotPoint[];
  stats: AttemptScoringStats;
  configUsed: ScoringConfig;
}
