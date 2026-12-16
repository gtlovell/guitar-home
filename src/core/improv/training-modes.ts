/**
 * Pure TypeScript Advanced Improv Training Modes (M10: LOV-280, LOV-281, LOV-282).
 *
 * Implements:
 *  1. Training Mode (LOV-280): locked-phrase auto tempo ramp stages strictly gated
 *     by the M6 scoring engine (`alignAndScoreTake`), progressive visual guide fade
 *     (`full_guide` -> `chords_only` -> `hidden`), and clean tempo ceiling tracking.
 *  2. Call-and-Response Improvisation Mode (LOV-281): half-loop call audition +
 *     lead-muted response capture plan, blue "IN" entry & green landing target
 *     scoring rewarding intentional guide tones (3rds, 7ths) & fusion tensions
 *     (9, #11, 13) over roots-only, groove offset/SD, and phrase resolution.
 *  3. Ear-Training Transcription Mode (LOV-282): strict visual hiding state machine
 *     (blind / starting-note-only / hold-to-peek / reveal), 50/75/100% speed playback,
 *     DI note-match + contour scoring, and `ReviewItem` spaced-repetition updates.
 *
 * Zero React, Next.js, DOM, or Node-only dependencies.
 */

import type { TakeAnalysisResult } from "../analysis/take-analyzer";
import { computeEffectiveBpm } from "../analytics/selectors";
import {
  synthesizeGuitarDiClip,
  type SynthNoteEvent,
} from "../dsp/guitar-synth";
import { midiToNoteName, STANDARD_GUITAR_TUNING } from "../music/constants";
import {
  scheduleReviewItem,
  type ReviewScheduleResult,
} from "../review/spacedRepetition";
import {
  AttemptScoreSchema,
  NoteResultSchema,
  type AttemptScore,
  type NoteResult,
  type Progression,
  type ReviewItem,
} from "../schema/entities";
import type { LessonNote } from "../schema/lesson";
import { resolveScoringConfig, type ScoringConfig } from "../scoring/config";
import {
  alignAndScoreTake,
  buildSkillSnapshots,
  buildTimingHistogram,
  classifyTimingBias,
  lessonToExpectedNotes,
  scoreTimingComponent,
} from "../scoring/engine";
import type {
  AttemptScoringSummary,
  ExpectedNote,
  SkillSnapshotPoint,
  TimingBiasClassification,
  TimingHistogramBucket,
} from "../scoring/types";
import { mod12, pitchClassToName, SCALE_DEFINITIONS } from "../theory/chords";
import {
  flattenProgressionTimeline,
  getChordSpanAtBeat,
  type ImprovStyleId,
  type ProgressionChordSpan,
  type ProgressionRecord,
  type ProgressionTimeline,
} from "../theory/progressions";
import {
  buildBackingArrangement,
  type BackingArrangement,
} from "./backing-sequencer";
import {
  buildCallResponseHeatmap,
  type ImprovHeatmapCell,
} from "./heatmap";
import { IMPROV_STYLE_PROFILES, type GeneratedPhrase } from "./types";

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Number(v.toFixed(1));
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function stdDev(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const avg = mean(values);
  let sumSq = 0;
  for (const v of values) {
    const d = v - avg;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / values.length);
}

// ===========================================================================
// 1. LOV-280: Improv Training Mode (Auto Tempo Ramp + Progressive Visual Fade)
// ===========================================================================

export type VisualFadeStage = "full_guide" | "chords_only" | "hidden";

export const VISUAL_FADE_STAGES: readonly VisualFadeStage[] = [
  "full_guide",
  "chords_only",
  "hidden",
] as const;

export const VISUAL_FADE_STAGE_META: Record<
  VisualFadeStage,
  {
    label: string;
    shortLabel: string;
    description: string;
  }
> = {
  full_guide: {
    label: "Full Guide",
    shortLabel: "Full Guide",
    description: "Staff, tab, active phrase fingering, and full chord-tone heatmap.",
  },
  chords_only: {
    label: "Chords Only",
    shortLabel: "Chords Only",
    description: "Tab hidden; fretboard displays chord roots, 3rds/7ths, and tensions only.",
  },
  hidden: {
    label: "Hidden (Memory)",
    shortLabel: "Hidden",
    description: "Staff, tab, and fretboard heatmap hidden — play the phrase from memory.",
  },
};

export type AutoFadePolicy = "coupled" | "after_target" | "manual";

export interface TrainingRampConfig {
  /** Starting playback speed percentage (25..100, default 60). */
  startSpeedPercent: number;
  /** Increment added upon passing a stage (1..25, default 5). */
  stepSpeedPercent: number;
  /** Target ceiling playback speed percentage (50..100, default 100). */
  targetSpeedPercent: number;
  /** Minimum measured overall & pitch accuracy % required to count as clean (70..98, default 85). */
  accuracyThreshold: number;
  /** Consecutive passing takes needed before auto-advancing stage (1..5, default 2). */
  requiredPassesPerStage: number;
  /** How visual fade advances: "coupled" with tempo ramp, "after_target", or "manual". */
  autoFadePolicy: AutoFadePolicy;
  /** Strict timing tolerance in ms for stage pass gate (default 25 ms). */
  maxTimingOffsetMs: number;
}

export const DEFAULT_TRAINING_RAMP_CONFIG: TrainingRampConfig = {
  startSpeedPercent: 60,
  stepSpeedPercent: 5,
  targetSpeedPercent: 100,
  accuracyThreshold: 85,
  requiredPassesPerStage: 2,
  autoFadePolicy: "coupled",
  maxTimingOffsetMs: 25,
};

export interface TrainingStageTakeRecord {
  attemptId: string;
  timestamp: string;
  speedPercent: number;
  effectiveBpm: number;
  visualFadeStage: VisualFadeStage;
  overall: number;
  pitchAccuracy: number | null;
  timingOffsetMs: number | null;
  timingSdMs: number | null;
  passedPitch: boolean;
  passedTiming: boolean;
  passedOverall: boolean;
  passedStage: boolean;
  advancedTempo: boolean;
  advancedFade: boolean;
  summaryReason: string;
}

export interface TrainingModeState {
  lockedPhraseId: string;
  lockedPhraseSeed: number;
  baseTempoBpm: number;
  config: TrainingRampConfig;
  currentSpeedPercent: number;
  visualFadeStage: VisualFadeStage;
  consecutiveCleanPasses: number;
  totalAttempts: number;
  totalCleanPasses: number;
  /** Highest effective BPM achieved on at least 1 clean pass. */
  highestCleanBpm: number | null;
  /** Highest effective BPM achieved across >= 3 clean passes (matches M8 3-clean-pass rule). */
  threePassCleanCeilingBpm: number | null;
  /** Effective BPMs of all clean passes in this training session. */
  cleanPassEffectiveBpms: number[];
  completedMastery: boolean;
  history: TrainingStageTakeRecord[];
}

export interface TrainingTakeEvaluation {
  scoring: AttemptScoringSummary;
  takeRecord: TrainingStageTakeRecord;
  nextState: TrainingModeState;
  advancedTempo: boolean;
  advancedFade: boolean;
  previousSpeedPercent: number;
  nextSpeedPercent: number;
  previousFadeStage: VisualFadeStage;
  nextFadeStage: VisualFadeStage;
}

export function normalizeTrainingRampConfig(
  input?: Partial<TrainingRampConfig>,
): TrainingRampConfig {
  const merged = { ...DEFAULT_TRAINING_RAMP_CONFIG, ...(input ?? {}) };
  const startSpeedPercent = Math.round(clamp(merged.startSpeedPercent, 25, 100));
  const targetSpeedPercent = Math.round(
    clamp(Math.max(startSpeedPercent, merged.targetSpeedPercent), startSpeedPercent, 100),
  );
  const stepSpeedPercent = Math.round(clamp(merged.stepSpeedPercent, 1, 25));
  const accuracyThreshold = Math.round(clamp(merged.accuracyThreshold, 60, 99));
  const requiredPassesPerStage = Math.round(clamp(merged.requiredPassesPerStage, 1, 5));
  const maxTimingOffsetMs = Math.round(clamp(merged.maxTimingOffsetMs, 8, 60));

  return {
    startSpeedPercent,
    stepSpeedPercent,
    targetSpeedPercent,
    accuracyThreshold,
    requiredPassesPerStage,
    autoFadePolicy: merged.autoFadePolicy,
    maxTimingOffsetMs,
  };
}

/**
 * Computes the ordered speed stages for a ramp config (e.g. 60, 65, 70, ..., 100).
 */
export function buildTrainingSpeedStages(config: TrainingRampConfig): number[] {
  const norm = normalizeTrainingRampConfig(config);
  const stages: number[] = [];
  let cursor = norm.startSpeedPercent;
  while (cursor < norm.targetSpeedPercent) {
    stages.push(cursor);
    cursor = Math.min(norm.targetSpeedPercent, cursor + norm.stepSpeedPercent);
  }
  if (stages[stages.length - 1] !== norm.targetSpeedPercent) {
    stages.push(norm.targetSpeedPercent);
  }
  return stages;
}

/**
 * Computes the appropriate visual-fade stage for a given speed in "coupled" mode.
 * Maps the speed ramp smoothly across Full Guide -> Chords Only -> Hidden.
 */
export function computeCoupledFadeStage(
  config: TrainingRampConfig,
  speedPercent: number,
  currentStage: VisualFadeStage,
): VisualFadeStage {
  const stages = buildTrainingSpeedStages(config);
  if (stages.length <= 1) {
    return currentStage;
  }
  const stageIdx = Math.max(
    0,
    stages.findIndex((s) => s >= speedPercent),
  );
  const ratio = stageIdx / Math.max(1, stages.length - 1);
  let target: VisualFadeStage = "full_guide";
  if (ratio >= 0.66) {
    target = "hidden";
  } else if (ratio >= 0.33) {
    target = "chords_only";
  }

  // Never regress visual fade automatically when advancing forward
  const curIdx = VISUAL_FADE_STAGES.indexOf(currentStage);
  const tgtIdx = VISUAL_FADE_STAGES.indexOf(target);
  return tgtIdx > curIdx ? target : currentStage;
}

export function getNextVisualFadeStage(stage: VisualFadeStage): VisualFadeStage {
  const idx = VISUAL_FADE_STAGES.indexOf(stage);
  if (idx < 0 || idx >= VISUAL_FADE_STAGES.length - 1) return "hidden";
  return VISUAL_FADE_STAGES[idx + 1]!;
}

/**
 * Initializes a locked-phrase Training Mode session.
 */
export function createTrainingModeState(
  phrase: Pick<GeneratedPhrase, "id" | "seed" | "tempoBpm">,
  config?: Partial<TrainingRampConfig>,
  initialFadeStage: VisualFadeStage = "full_guide",
): TrainingModeState {
  const norm = normalizeTrainingRampConfig(config);
  return {
    lockedPhraseId: phrase.id,
    lockedPhraseSeed: phrase.seed,
    baseTempoBpm: phrase.tempoBpm,
    config: norm,
    currentSpeedPercent: norm.startSpeedPercent,
    visualFadeStage: initialFadeStage,
    consecutiveCleanPasses: 0,
    totalAttempts: 0,
    totalCleanPasses: 0,
    highestCleanBpm: null,
    threePassCleanCeilingBpm: null,
    cleanPassEffectiveBpms: [],
    completedMastery: false,
    history: [],
  };
}

/**
 * Converts a `GeneratedPhrase` into `ExpectedNote[]` scaled to `speedPercent`,
 * preserving chord-tone & strong-beat metadata for M6 scoring.
 */
export function phraseToExpectedNotes(
  phrase: GeneratedPhrase,
  speedPercent: number,
): ExpectedNote[] {
  const speedRatio = clamp(speedPercent / 100, 0.25, 1.0);
  const baseExpected = lessonToExpectedNotes(phrase.lessonDocument, {
    speedRatio,
  });
  const detailById = new Map(phrase.notes.map((n) => [n.id, n]));
  return baseExpected.map((exp) => {
    const detail = detailById.get(exp.id);
    return {
      ...exp,
      isChordTone: detail?.isChordTone ?? exp.isChordTone,
      isStrongBeat: detail?.isStrongBeat ?? exp.isStrongBeat,
    };
  });
}

/**
 * Evaluates a dry-DI take in Training Mode using the M6 scoring engine (`alignAndScoreTake`).
 * Tempo-ramp and visual-fade advancement are strictly gated by measured pitch and timing accuracy.
 */
export function evaluateTrainingModeTake(options: {
  attemptId: string;
  phrase: GeneratedPhrase;
  state: TrainingModeState;
  analysis: TakeAnalysisResult;
  deviceInputLatencyMs?: number;
  scoringConfig?: Partial<ScoringConfig> | null;
  timestampIso?: string;
}): TrainingTakeEvaluation {
  const { attemptId, phrase, state, analysis } = options;
  const timestamp = options.timestampIso ?? new Date().toISOString();
  const scoringCfg = resolveScoringConfig(options.scoringConfig);

  const expectedNotes = phraseToExpectedNotes(phrase, state.currentSpeedPercent);
  const scoring = alignAndScoreTake({
    attemptId,
    expectedNotes,
    analysis,
    deviceInputLatencyMs: options.deviceInputLatencyMs,
    config: scoringCfg,
  });

  const { score } = scoring;
  const threshold = state.config.accuracyThreshold;
  const maxTimingMs = state.config.maxTimingOffsetMs;

  const passedOverall = score.overall >= threshold;
  const passedPitch =
    score.pitch_accuracy === null ? passedOverall : score.pitch_accuracy >= threshold;
  const passedTiming =
    score.timing_offset_ms === null
      ? true
      : Math.abs(score.timing_offset_ms) <= maxTimingMs &&
        (score.timing_sd_ms === null || score.timing_sd_ms <= maxTimingMs * 1.6);

  const passedStage = passedOverall && passedPitch && passedTiming;
  const effectiveBpm = computeEffectiveBpm(
    phrase.tempoBpm,
    state.currentSpeedPercent / 100,
  );

  let nextSpeed = state.currentSpeedPercent;
  let nextFade = state.visualFadeStage;
  let nextConsecutive = passedStage ? state.consecutiveCleanPasses + 1 : 0;
  let advancedTempo = false;
  let advancedFade = false;
  let completedMastery = state.completedMastery;
  let summaryReason = "";

  if (passedStage) {
    if (nextConsecutive >= state.config.requiredPassesPerStage) {
      if (state.currentSpeedPercent < state.config.targetSpeedPercent) {
        nextSpeed = Math.min(
          state.config.targetSpeedPercent,
          state.currentSpeedPercent + state.config.stepSpeedPercent,
        );
        advancedTempo = nextSpeed > state.currentSpeedPercent;
        nextConsecutive = 0;

        if (state.config.autoFadePolicy === "coupled") {
          const coupledFade = computeCoupledFadeStage(
            state.config,
            nextSpeed,
            state.visualFadeStage,
          );
          if (coupledFade !== state.visualFadeStage) {
            nextFade = coupledFade;
            advancedFade = true;
          }
        }
        summaryReason = advancedFade
          ? `Stage cleared! Ramped to ${nextSpeed}% (${computeEffectiveBpm(phrase.tempoBpm, nextSpeed / 100)} BPM) and faded guide to ${VISUAL_FADE_STAGE_META[nextFade].label}.`
          : `Stage cleared! Auto-ramped tempo to ${nextSpeed}% (${computeEffectiveBpm(phrase.tempoBpm, nextSpeed / 100)} BPM).`;
      } else if (
        state.config.autoFadePolicy !== "manual" &&
        state.visualFadeStage !== "hidden"
      ) {
        // Already at target speed: advance progressive visual fade stage!
        nextFade = getNextVisualFadeStage(state.visualFadeStage);
        advancedFade = nextFade !== state.visualFadeStage;
        nextConsecutive = 0;
        summaryReason = `Target speed mastered! Visual guide faded to ${VISUAL_FADE_STAGE_META[nextFade].label}.`;
      } else {
        completedMastery = true;
        summaryReason = `Mastery achieved at ${nextSpeed}% (${effectiveBpm} BPM) on ${VISUAL_FADE_STAGE_META[nextFade].label}!`;
      }
    } else {
      const remaining = state.config.requiredPassesPerStage - nextConsecutive;
      summaryReason = `Clean pass (${score.overall}%). ${remaining} more clean pass${remaining === 1 ? "" : "es"} at ${state.currentSpeedPercent}% to advance.`;
    }
  } else {
    const reasons: string[] = [];
    if (!passedPitch && score.pitch_accuracy !== null) {
      reasons.push(`pitch ${score.pitch_accuracy}% < ${threshold}%`);
    }
    if (!passedTiming && score.timing_offset_ms !== null) {
      reasons.push(
        `timing ${score.timing_offset_ms >= 0 ? "+" : ""}${score.timing_offset_ms}ms / SD ${score.timing_sd_ms ?? 0}ms`,
      );
    }
    if (reasons.length === 0) {
      reasons.push(`overall ${score.overall}% < ${threshold}%`);
    }
    summaryReason = `Hold at ${state.currentSpeedPercent}% — streak reset (${reasons.join(", ")}).`;
  }

  const nextCleanBpms = passedStage
    ? [...state.cleanPassEffectiveBpms, effectiveBpm]
    : [...state.cleanPassEffectiveBpms];
  const sortedDesc = [...nextCleanBpms].sort((a, b) => b - a);
  const highestCleanBpm = sortedDesc[0] ?? state.highestCleanBpm;
  const threePassCleanCeilingBpm =
    sortedDesc.length >= 3 ? sortedDesc[2]! : state.threePassCleanCeilingBpm;

  const takeRecord: TrainingStageTakeRecord = {
    attemptId,
    timestamp,
    speedPercent: state.currentSpeedPercent,
    effectiveBpm,
    visualFadeStage: state.visualFadeStage,
    overall: score.overall,
    pitchAccuracy: score.pitch_accuracy,
    timingOffsetMs: score.timing_offset_ms,
    timingSdMs: score.timing_sd_ms,
    passedPitch,
    passedTiming,
    passedOverall,
    passedStage,
    advancedTempo,
    advancedFade,
    summaryReason,
  };

  const nextState: TrainingModeState = {
    ...state,
    currentSpeedPercent: nextSpeed,
    visualFadeStage: nextFade,
    consecutiveCleanPasses: nextConsecutive,
    totalAttempts: state.totalAttempts + 1,
    totalCleanPasses: state.totalCleanPasses + (passedStage ? 1 : 0),
    highestCleanBpm,
    threePassCleanCeilingBpm,
    cleanPassEffectiveBpms: nextCleanBpms,
    completedMastery,
    history: [takeRecord, ...state.history].slice(0, 30),
  };

  return {
    scoring,
    takeRecord,
    nextState,
    advancedTempo,
    advancedFade,
    previousSpeedPercent: state.currentSpeedPercent,
    nextSpeedPercent: nextSpeed,
    previousFadeStage: state.visualFadeStage,
    nextFadeStage: nextFade,
  };
}

/**
 * Deterministic dry-DI phrase synthesizer for Training Mode and Ear-Training Mode.
 * Allows end-to-end verification of the real DSP -> M6 scoring -> ramp pipeline.
 */
export function synthesizePhraseDiTake(
  phrase: GeneratedPhrase,
  options: {
    speedPercent?: number;
    quality?: "clean" | "sloppy" | "partial";
    sampleRate?: number;
    timingBiasMs?: number;
    seed?: number;
  } = {},
): { samples: Float32Array; sampleRate: number; durationSec: number } {
  const sampleRate = options.sampleRate ?? 48000;
  const speedPercent = options.speedPercent ?? 100;
  const quality = options.quality ?? "clean";
  const expected = phraseToExpectedNotes(phrase, speedPercent);

  const events: SynthNoteEvent[] = [];
  let maxEnd = 1.2;

  expected.forEach((note, idx) => {
    // In "partial" quality, skip every 3rd note and shift every 2nd by 2 semitones
    if (quality === "partial" && idx % 3 === 2) {
      return;
    }

    const timingOffsetSec =
      ((options.timingBiasMs ?? 0) +
        (quality === "sloppy"
          ? (idx % 2 === 0 ? 48 : -44)
          : quality === "partial"
            ? 14
            : idx % 2 === 0
              ? 2
              : -2)) /
      1000;

    const pitchShift =
      quality === "sloppy"
        ? idx % 2 === 0
          ? 1.1
          : -0.9
        : quality === "partial" && idx % 2 === 1
          ? 2
          : 0;

    const startSec = Math.max(0.04, note.expectedTimeSec + timingOffsetSec);
    // Keep crisp separation between consecutive notes for clean onset segmentation
    const nextExp = expected[idx + 1];
    const gapCap = nextExp
      ? Math.max(0.09, nextExp.expectedTimeSec - note.expectedTimeSec - 0.03)
      : note.durationSec;
    const dur = clamp(Math.min(note.durationSec * 0.85, gapCap), 0.09, 0.9);
    const isBend = note.bendSemitones !== undefined && note.bendSemitones > 0;

    events.push({
      startSec,
      durationSec: dur,
      midi: note.midiPitch + pitchShift,
      gain: 0.48,
      picked: true,
      ...(isBend
        ? {
            bend: {
              semitones: note.bendSemitones ?? 2,
              riseStartOffsetSec: Math.min(0.04, dur * 0.12),
              riseDurationSec: Math.min(0.14, dur * 0.28),
              holdDurationSec: Math.max(0.08, dur * 0.48),
              peakCentsBias: quality === "sloppy" ? -38 : 1.5,
            },
          }
        : {}),
    });

    maxEnd = Math.max(maxEnd, startSec + dur + 0.25);
  });

  const samples = synthesizeGuitarDiClip(
    {
      sampleRate,
      durationSec: maxEnd,
      noiseFloorAmplitude: 0.0004,
      seed: options.seed ?? phrase.seed,
    },
    events,
  );

  return { samples, sampleRate, durationSec: maxEnd };
}

// ===========================================================================
// 2. LOV-281: Call-and-Response Improvisation Mode
// ===========================================================================

export type CallResponsePhase = "call" | "response";

export interface CallResponsePlan {
  id: string;
  progressionId: string;
  progressionName: string;
  style: ImprovStyleId;
  tempoBpm: number;
  beatsPerBar: number;
  totalBars: number;
  callBars: number;
  responseBars: number;
  callStartBeat: number;
  callEndBeat: number;
  responseStartBeat: number;
  responseEndBeat: number;
  callDurationSec: number;
  responseDurationSec: number;
  totalDurationSec: number;
  /** Progression used for the full Call+Response loop (doubled if original was 1 bar). */
  loopProgression: Pick<Progression, "id" | "bars_json">;
  timeline: ProgressionTimeline;
  /** Call-half guitar phrase notes (muted during Response half). */
  callNotes: LessonNote[];
  /** First response chord span (drives the blue "IN" entry note). */
  firstResponseChord: ProgressionChordSpan;
  /** Last response chord span (drives phrase resolution target). */
  finalResponseChord: ProgressionChordSpan;
  /** Blue "IN" entry note suggestion on the fretboard. */
  entryNote: ImprovHeatmapCell | null;
  /** Green landing target notes for the first response chord. */
  landingTargets: ImprovHeatmapCell[];
  fretBlock: { minFret: number; maxFret: number };
  allowedStrings: number[];
}

export interface CallResponsePhaseSnapshot {
  phase: CallResponsePhase;
  loopTimeSec: number;
  phaseElapsedSec: number;
  phaseDurationSec: number;
  phaseProgress: number; // 0..1
  barInLoop: number; // 1..totalBars
  activeChordSpan: ProgressionChordSpan;
}

export type ResponseToneCategory =
  | "guide_tone"
  | "prepared_tension"
  | "root_or_fifth"
  | "scale_tone"
  | "resolved_chromatic"
  | "outside";

export interface CallResponseNoteFeedback {
  noteIndex: number;
  timeInResponseSec: number;
  beatInLoop: number;
  barNumber: number;
  beatInBar: number;
  midiFloat: number;
  noteName: string;
  chordSymbol: string;
  isStrongBeat: boolean;
  category: ResponseToneCategory;
  degreeLabel: string;
  timingOffsetMs: number;
  nearEntryNote: boolean;
  isFinalResolution: boolean;
  scorePoints: number;
}

export interface CallResponseEvaluation {
  attemptId: string;
  planId: string;
  score: AttemptScore;
  noteResults: NoteResult[];
  skillSnapshots: SkillSnapshotPoint[];
  chordToneTargeting: number;
  phraseResolutionScore: number;
  timingOffsetMs: number | null;
  timingSdMs: number | null;
  timingBiasLabel: TimingBiasClassification;
  timingHistogram: TimingHistogramBucket[];
  breakdown: {
    totalNotes: number;
    strongBeatNotes: number;
    guideToneHits: number;
    tensionHits: number;
    rootFifthHits: number;
    scaleToneHits: number;
    outsideHits: number;
    hitEntryNote: boolean;
    resolvedOnTarget: boolean;
    finalNoteName: string | null;
    finalNoteDegree: string | null;
    finalChordSymbol: string;
  };
  noteFeedback: CallResponseNoteFeedback[];
  coachingSummary: string;
}

/**
 * Builds a Call-and-Response loop plan from any progression and active phrase:
 *  - First half of loop: Call phrase plays over backing.
 *  - Second half of loop: Lead guitar mutes; player improvises dry-DI response
 *    guided by a blue "IN" entry note and green chord-tone/tension landing targets.
 */
export function buildCallResponsePlan(options: {
  progression: Pick<ProgressionRecord, "id" | "name" | "bars_json">;
  phrase: GeneratedPhrase;
  style: ImprovStyleId;
  tempoBpm: number;
  beatsPerBar?: number;
  tuning?: readonly number[];
}): CallResponsePlan {
  const beatsPerBar = options.beatsPerBar ?? 4;
  const origBars = options.progression.bars_json;
  // Ensure at least 2 bars so Call and Response each occupy a clean musical half
  const loopBars =
    origBars.length >= 2 ? origBars : [...origBars, ...origBars];

  const loopProgression: Pick<Progression, "id" | "bars_json"> = {
    id: options.progression.id,
    bars_json: loopBars,
  };

  const timeline = flattenProgressionTimeline(
    loopProgression,
    options.tempoBpm,
    beatsPerBar,
  );
  const callBars = Math.max(1, Math.floor(timeline.totalBars / 2));
  const responseBars = Math.max(1, timeline.totalBars - callBars);
  const callStartBeat = 0;
  const callEndBeat = callBars * beatsPerBar;
  const responseStartBeat = callEndBeat;
  const responseEndBeat = timeline.totalBeats;

  const secPerBeat = 60 / timeline.tempoBpm;
  const callDurationSec = Number((callEndBeat * secPerBeat).toFixed(4));
  const responseDurationSec = Number(
    ((responseEndBeat - responseStartBeat) * secPerBeat).toFixed(4),
  );

  // Slice phrase notes strictly inside the Call half
  const callNotes = options.phrase.lessonDocument.notes
    .filter((n) => n.startBeat < callEndBeat - 0.01)
    .map((n) => ({
      ...n,
      durationBeats: Math.min(n.durationBeats, Math.max(0.125, callEndBeat - n.startBeat)),
    }));

  const lastCallMidi =
    callNotes.length > 0 ? callNotes[callNotes.length - 1]!.midiPitch : 62;

  const firstResponseChord =
    getChordSpanAtBeat(timeline, responseStartBeat) ?? timeline.spans[0]!;
  const finalResponseChord =
    getChordSpanAtBeat(timeline, Math.max(responseStartBeat, responseEndBeat - 0.25)) ??
    timeline.spans[timeline.spans.length - 1]!;

  const overlay = buildCallResponseHeatmap({
    chord: firstResponseChord.parsed,
    style: options.style,
    fretBlock: options.phrase.fretBlock,
    allowedStrings: options.phrase.allowedStrings,
    referenceMidiPitch: lastCallMidi,
    tuning: options.tuning ?? STANDARD_GUITAR_TUNING,
  });

  return {
    id: `cr-${options.progression.id}-${options.phrase.seed}`,
    progressionId: options.progression.id,
    progressionName: options.progression.name,
    style: options.style,
    tempoBpm: timeline.tempoBpm,
    beatsPerBar,
    totalBars: timeline.totalBars,
    callBars,
    responseBars,
    callStartBeat,
    callEndBeat,
    responseStartBeat,
    responseEndBeat,
    callDurationSec,
    responseDurationSec,
    totalDurationSec: timeline.totalDurationSec,
    loopProgression,
    timeline,
    callNotes,
    firstResponseChord,
    finalResponseChord,
    entryNote: overlay.entryCell,
    landingTargets: overlay.landingCells,
    fretBlock: { ...options.phrase.fretBlock },
    allowedStrings: [...options.phrase.allowedStrings],
  };
}

/**
 * Builds the Call-and-Response backing arrangement:
 * drums, bass, and keys play continuously for the entire loop, while the
 * lead `guitar` channel sounds ONLY in the Call half and is muted during Response.
 */
export function buildCallResponseBackingArrangement(
  plan: CallResponsePlan,
): BackingArrangement {
  return buildBackingArrangement({
    progression: plan.loopProgression,
    style: plan.style,
    tempoBpm: plan.tempoBpm,
    phraseNotes: plan.callNotes,
    beatsPerBar: plan.beatsPerBar,
  });
}

/**
 * Resolves whether the playhead is currently in the Call or Response half.
 */
export function getCallResponsePhaseAtTime(
  plan: CallResponsePlan,
  trackTimeSec: number,
): CallResponsePhaseSnapshot {
  const total = Math.max(0.25, plan.totalDurationSec);
  const loopTimeSec = ((trackTimeSec % total) + total) % total;
  const secPerBeat = 60 / plan.tempoBpm;
  const beatInLoop = loopTimeSec / secPerBeat;
  const barInLoop = Math.min(
    plan.totalBars,
    Math.floor(beatInLoop / plan.beatsPerBar) + 1,
  );
  const activeChordSpan =
    getChordSpanAtBeat(plan.timeline, beatInLoop) ?? plan.timeline.spans[0]!;

  if (loopTimeSec < plan.callDurationSec) {
    return {
      phase: "call",
      loopTimeSec,
      phaseElapsedSec: loopTimeSec,
      phaseDurationSec: plan.callDurationSec,
      phaseProgress: clamp(loopTimeSec / Math.max(0.1, plan.callDurationSec), 0, 1),
      barInLoop,
      activeChordSpan,
    };
  }

  const respElapsed = loopTimeSec - plan.callDurationSec;
  return {
    phase: "response",
    loopTimeSec,
    phaseElapsedSec: respElapsed,
    phaseDurationSec: plan.responseDurationSec,
    phaseProgress: clamp(
      respElapsed / Math.max(0.1, plan.responseDurationSec),
      0,
      1,
    ),
    barInLoop,
    activeChordSpan,
  };
}

/**
 * Computes signed timing offset in ms against the nearest groove subdivision
 * for the active style (straight 16ths for funk/fusion, swung 8ths for jazz, 8ths for rock).
 */
function computeGrooveOffsetMs(
  beatInResponse: number,
  style: ImprovStyleId,
  secPerBeatAtSpeed: number,
): number {
  const profile = IMPROV_STYLE_PROFILES[style];
  const wholeBeat = Math.floor(beatInResponse);
  const frac = beatInResponse - wholeBeat;

  let gridSlots: readonly number[];
  if (style === "smooth_jazz") {
    // Downbeat, swung 8th (~0.58-0.62), and next beat
    gridSlots = [0, profile.swingRatio, 1];
  } else if (style === "singing_rock") {
    gridSlots = [0, 0.5, 1];
  } else {
    // tight_funk & fusion_legato: 16th-note pocket grid
    gridSlots = [0, 0.25, 0.5, 0.75, 1];
  }

  let bestDiffBeats = Infinity;
  for (const slot of gridSlots) {
    const diff = frac - slot;
    if (Math.abs(diff) < Math.abs(bestDiffBeats)) {
      bestDiffBeats = diff;
    }
  }
  return round1(bestDiffBeats * secPerBeatAtSpeed * 1000);
}

/**
 * Evaluates a dry-DI improvised Response take in Call-and-Response mode (LOV-281).
 *
 * Specifically scores:
 *  - `chord_tone_targeting`: rewards intentional guide tones (3rds, 7ths) and
 *    prepared fusion tensions (9, #11, 13, altered tensions) higher than roots-only.
 *  - Groove timing offset (rushing/dragging/in-pocket) and SD against style grid.
 *  - Phrase resolution on the final landing note.
 */
export function evaluateCallAndResponseTake(options: {
  attemptId: string;
  plan: CallResponsePlan;
  analysis: TakeAnalysisResult;
  speedPercent?: number;
  deviceInputLatencyMs?: number;
  scoringConfig?: Partial<ScoringConfig> | null;
}): CallResponseEvaluation {
  const { attemptId, plan, analysis } = options;
  const config = resolveScoringConfig(options.scoringConfig);
  const speedRatio = clamp((options.speedPercent ?? 100) / 100, 0.25, 1.0);
  const secPerBeatAtSpeed = 60 / (plan.tempoBpm * speedRatio);

  const targetLatencyMs = Math.max(
    0,
    options.deviceInputLatencyMs ?? analysis.latencyCompensatedMs,
  );
  const deltaLatencySec = (targetLatencyMs - analysis.latencyCompensatedMs) / 1000;

  const validNotes = analysis.notes
    .filter(
      (n) =>
        !n.lowConfidence &&
        n.confidence >= config.minConfidenceThreshold &&
        n.medianMidiFloat !== null,
    )
    .map((n) => ({
      note: n,
      adjustedSec: Math.max(0, n.startTimeSec - deltaLatencySec),
    }))
    .sort((a, b) => a.adjustedSec - b.adjustedSec);

  const noteFeedback: CallResponseNoteFeedback[] = [];
  const noteResults: NoteResult[] = [];
  const timingOffsetsMs: number[] = [];

  let strongBeatNotes = 0;
  let guideToneHits = 0;
  let tensionHits = 0;
  let rootFifthHits = 0;
  let scaleToneHits = 0;
  let outsideHits = 0;
  let hitEntryNote = false;

  const strongBeatScores: number[] = [];
  const allNoteHarmonyScores: number[] = [];

  for (let i = 0; i < validNotes.length; i += 1) {
    const item = validNotes[i]!;
    const midiFloat = item.note.medianMidiFloat!;
    const roundedMidi = Math.round(midiFloat);
    const pc = mod12(roundedMidi);
    const centsErr = round1((midiFloat - roundedMidi) * 100);

    const beatInResponse = item.adjustedSec / secPerBeatAtSpeed;
    const clampedRespBeat = clamp(
      beatInResponse,
      0,
      Math.max(0.01, plan.responseEndBeat - plan.responseStartBeat - 0.01),
    );
    const beatInLoop = plan.responseStartBeat + clampedRespBeat;
    const barNumber = Math.floor(beatInLoop / plan.beatsPerBar) + 1;
    const beatInBar = (beatInLoop % plan.beatsPerBar) + 1;

    const chordSpan =
      getChordSpanAtBeat(plan.timeline, beatInLoop) ?? plan.firstResponseChord;
    const chord = chordSpan.parsed;
    const toneInfo = chord.toneRoleMap[pc];

    // Determine primary scale pitch classes for scale-tone classification
    const styleProfile = IMPROV_STYLE_PROFILES[plan.style];
    const primaryScaleId =
      chord.compatibleScales.find((s) =>
        styleProfile.preferredScaleOrder.includes(s.id),
      )?.id ??
      chord.compatibleScales[0]?.id ??
      "dorian";
    const scaleDef = SCALE_DEFINITIONS[primaryScaleId];
    const scalePcs = new Set(
      scaleDef.intervals.map((iv) => mod12(chord.rootPitchClass + iv)),
    );
    const bluePc = mod12(chord.rootPitchClass + scaleDef.blueNoteInterval);

    // Check strong beat (within +/-0.22 beats of beat 1 or beat 3, or chord change downbeat)
    const distToBeat1 = Math.min(
      Math.abs((beatInLoop % plan.beatsPerBar) - 0),
      Math.abs((beatInLoop % plan.beatsPerBar) - plan.beatsPerBar),
    );
    const distToBeat3 = Math.abs((beatInLoop % plan.beatsPerBar) - 2);
    const distToChordStart = Math.abs(beatInLoop - chordSpan.startBeat);
    const isStrongBeat =
      distToBeat1 <= 0.22 || distToBeat3 <= 0.22 || distToChordStart <= 0.22;

    // Also inspect if a chromatic approach resolves by half-step into a chord tone on the next note
    const nextItem = validNotes[i + 1];
    let resolvesChromatically = false;
    if (nextItem?.note.medianMidiFloat !== null && nextItem !== undefined) {
      const nextRounded = Math.round(nextItem.note.medianMidiFloat);
      const nextPc = mod12(nextRounded);
      const nextRole = chord.toneRoleMap[nextPc];
      if (Math.abs(nextRounded - roundedMidi) === 1 && nextRole) {
        resolvesChromatically = true;
      }
    }

    let category: ResponseToneCategory;
    let degreeLabel = pitchClassToName(pc);
    let scorePoints: number;

    if (toneInfo && (toneInfo.role === "third" || toneInfo.role === "seventh")) {
      category = "guide_tone";
      degreeLabel = toneInfo.degreeLabel;
      scorePoints = 100;
      guideToneHits += 1;
    } else if (
      (toneInfo && toneInfo.role === "extension") ||
      // Also recognize tasteful upper extensions (9, #11, 13) in scale for fusion/jazz
      (scalePcs.has(pc) &&
        !toneInfo &&
        [2, 6, 9].includes(mod12(pc - chord.rootPitchClass)) &&
        (plan.style === "fusion_legato" || plan.style === "smooth_jazz"))
    ) {
      category = "prepared_tension";
      const rel = mod12(pc - chord.rootPitchClass);
      degreeLabel =
        toneInfo?.degreeLabel ??
        (rel === 2 ? "9" : rel === 6 ? "#11" : rel === 9 ? "13" : "ext");
      scorePoints = 96;
      tensionHits += 1;
    } else if (
      toneInfo &&
      (toneInfo.role === "root" || toneInfo.role === "fifth" || toneInfo.role === "bass")
    ) {
      category = "root_or_fifth";
      degreeLabel = toneInfo.degreeLabel;
      // Intentionally scored slightly below guide tones & prepared tensions so
      // players are rewarded for colorful voice-leading rather than roots-only.
      scorePoints = 82;
      rootFifthHits += 1;
    } else if (scalePcs.has(pc) || pc === bluePc) {
      category = "scale_tone";
      degreeLabel = pc === bluePc ? "b5" : "scale";
      scorePoints = isStrongBeat ? 64 : 80;
      scaleToneHits += 1;
    } else if (resolvesChromatically && !isStrongBeat) {
      category = "resolved_chromatic";
      degreeLabel = "chr→";
      scorePoints = 78;
      scaleToneHits += 1;
    } else {
      category = "outside";
      degreeLabel = "out";
      scorePoints = resolvesChromatically ? 48 : 25;
      outsideHits += 1;
    }

    const timingOffsetMs = computeGrooveOffsetMs(
      beatInResponse,
      plan.style,
      secPerBeatAtSpeed,
    );
    timingOffsetsMs.push(timingOffsetMs);

    const nearEntryNote =
      i === 0 &&
      plan.entryNote !== null &&
      (pc === plan.entryNote.pitchClass ||
        Math.abs(roundedMidi - plan.entryNote.midiPitch) <= 2);
    if (nearEntryNote) {
      hitEntryNote = true;
    }

    const isFinalResolution = i === validNotes.length - 1;
    if (isStrongBeat) {
      strongBeatNotes += 1;
      strongBeatScores.push(scorePoints);
    }
    allNoteHarmonyScores.push(scorePoints);

    noteFeedback.push({
      noteIndex: i,
      timeInResponseSec: round1(item.adjustedSec),
      beatInLoop: Number(beatInLoop.toFixed(2)),
      barNumber,
      beatInBar: Number(beatInBar.toFixed(2)),
      midiFloat: Number(midiFloat.toFixed(2)),
      noteName: midiToNoteName(roundedMidi),
      chordSymbol: chord.symbol,
      isStrongBeat,
      category,
      degreeLabel,
      timingOffsetMs,
      nearEntryNote,
      isFinalResolution,
      scorePoints,
    });

    noteResults.push(
      NoteResultSchema.parse({
        id: `${attemptId}-cr-${i + 1}`,
        attempt_id: attemptId,
        expected_note_id: null,
        detected_pitch: Number(midiFloat.toFixed(2)),
        cents_error: centsErr,
        onset_offset_ms: timingOffsetMs,
        detected: true,
        confidence: Number(clamp(item.note.confidence, 0, 1).toFixed(3)),
      }),
    );
  }

  // 1. Chord-tone targeting score (0-100): heavily weights strong-beat guide tones & prepared tensions
  let chordToneTargeting = 0;
  if (validNotes.length > 0) {
    const strongAvg =
      strongBeatScores.length > 0
        ? mean(strongBeatScores)
        : mean(allNoteHarmonyScores);
    const overallHarmonyAvg = mean(allNoteHarmonyScores);
    // Reward using at least one guide tone or prepared tension (not purely roots/5ths)
    const colorfulRatio =
      (guideToneHits + tensionHits) / Math.max(1, validNotes.length);
    const guideVarietyBonus =
      guideToneHits + tensionHits > 0 ? Math.min(6, colorfulRatio * 10) : -6;
    chordToneTargeting = round1(
      clamp(0.68 * strongAvg + 0.32 * overallHarmonyAvg + guideVarietyBonus, 0, 100),
    );
  }

  // 2. Groove pocket timing offset & SD
  const timingOffsetMs =
    timingOffsetsMs.length > 0 ? round1(mean(timingOffsetsMs)) : null;
  const timingSdMs =
    timingOffsetsMs.length > 0 ? round1(stdDev(timingOffsetsMs)) : null;
  const timingBiasLabel = classifyTimingBias(
    timingOffsetMs ?? 0,
    config.timingToleranceMs,
  );
  const timingHistogram = buildTimingHistogram(
    timingOffsetsMs,
    config.timingToleranceMs,
  );

  // 3. Phrase resolution score (0-100): final landing note on chord/guide tone + clean intonation
  const finalNote = noteFeedback[noteFeedback.length - 1] ?? null;
  let phraseResolutionScore = 0;
  let resolvedOnTarget = false;
  if (finalNote) {
    if (finalNote.category === "guide_tone") {
      phraseResolutionScore = 98;
      resolvedOnTarget = true;
    } else if (finalNote.category === "prepared_tension") {
      phraseResolutionScore = 94;
      resolvedOnTarget = true;
    } else if (finalNote.category === "root_or_fifth") {
      phraseResolutionScore = 90;
      resolvedOnTarget = true;
    } else if (finalNote.category === "scale_tone") {
      phraseResolutionScore = 66;
    } else {
      phraseResolutionScore = 35;
    }
    if (hitEntryNote) {
      phraseResolutionScore = Math.min(100, phraseResolutionScore + 4);
    }
  }

  // Intonation accuracy across played notes (cents distance to nearest semitone)
  const inTuneNotes = noteResults.filter(
    (nr) =>
      nr.cents_error !== null && Math.abs(nr.cents_error) <= config.pitchToleranceCents,
  ).length;
  const pitchAccuracy =
    noteResults.length > 0
      ? round1((inTuneNotes / noteResults.length) * 100)
      : null;

  // Composite overall score
  const timingComponent =
    timingOffsetMs !== null && timingSdMs !== null
      ? scoreTimingComponent(timingOffsetMs, timingSdMs, config)
      : 0;
  const overall =
    validNotes.length === 0
      ? 0
      : round1(
          clamp(
            0.45 * chordToneTargeting +
              0.3 * timingComponent +
              0.25 * phraseResolutionScore,
            0,
            100,
          ),
        );

  const score = AttemptScoreSchema.parse({
    attempt_id: attemptId,
    pitch_accuracy: pitchAccuracy,
    bend_accuracy: null,
    vibrato_score: null,
    timing_offset_ms: timingOffsetMs,
    timing_sd_ms: timingSdMs,
    legato_evenness: null,
    chord_tone_targeting: chordToneTargeting,
    overall,
  });

  const skillSnapshots = buildSkillSnapshots(score);

  const coachingSummary =
    validNotes.length === 0
      ? "No response notes detected during the response bars. Play dry DI over the muted lead bars."
      : [
          `Chord-tone targeting ${chordToneTargeting}% (${guideToneHits} guide tones, ${tensionHits} tensions, ${rootFifthHits} roots/5ths).`,
          timingOffsetMs !== null && timingSdMs !== null
            ? `Groove ${timingBiasLabel.replace("_", " ")} (${timingOffsetMs >= 0 ? "+" : ""}${timingOffsetMs} ms, SD ${timingSdMs} ms).`
            : "",
          finalNote
            ? resolvedOnTarget
              ? `Resolved cleanly on ${finalNote.noteName} (${finalNote.degreeLabel}) over ${finalNote.chordSymbol}.`
              : `Ended on ${finalNote.noteName} (${finalNote.degreeLabel}) over ${finalNote.chordSymbol} — aim for a green target (3rd, 7th, or root).`
            : "",
        ]
          .filter(Boolean)
          .join(" ");

  return {
    attemptId,
    planId: plan.id,
    score,
    noteResults,
    skillSnapshots,
    chordToneTargeting,
    phraseResolutionScore,
    timingOffsetMs,
    timingSdMs,
    timingBiasLabel,
    timingHistogram,
    breakdown: {
      totalNotes: validNotes.length,
      strongBeatNotes,
      guideToneHits,
      tensionHits,
      rootFifthHits,
      scaleToneHits,
      outsideHits,
      hitEntryNote,
      resolvedOnTarget,
      finalNoteName: finalNote?.noteName ?? null,
      finalNoteDegree: finalNote?.degreeLabel ?? null,
      finalChordSymbol: finalNote?.chordSymbol ?? plan.finalResponseChord.symbol,
    },
    noteFeedback,
    coachingSummary,
  };
}

/**
 * Synthesizes a deterministic improvised DI response clip for Call-and-Response mode
 * verification and unit/E2E testing.
 */
export function synthesizeCallResponseDiTake(
  plan: CallResponsePlan,
  options: {
    profile?: "guide_tones" | "roots_only" | "off_grid_outside";
    speedPercent?: number;
    sampleRate?: number;
    seed?: number;
  } = {},
): { samples: Float32Array; sampleRate: number; durationSec: number } {
  const sampleRate = options.sampleRate ?? 48000;
  const profile = options.profile ?? "guide_tones";
  const speedRatio = clamp((options.speedPercent ?? 100) / 100, 0.25, 1.0);
  const secPerBeat = 60 / (plan.tempoBpm * speedRatio);
  const responseBeats = plan.responseEndBeat - plan.responseStartBeat;

  // Build 4-8 response notes across the response bars
  const noteBeats: number[] = [];
  const step = responseBeats >= 8 ? 1.0 : 0.5;
  for (let b = 0; b < responseBeats - 0.25; b += step) {
    noteBeats.push(b);
    if (noteBeats.length >= 7) break;
  }

  const events: SynthNoteEvent[] = [];
  let maxEnd = Math.max(1.5, responseBeats * secPerBeat + 0.3);

  noteBeats.forEach((relBeat, idx) => {
    const loopBeat = plan.responseStartBeat + relBeat;
    const span =
      getChordSpanAtBeat(plan.timeline, loopBeat) ?? plan.firstResponseChord;
    const chord = span.parsed;

    let targetPc = chord.rootPitchClass;
    if (profile === "guide_tones") {
      // Alternate between blue entry note, 3rds/7ths, and prepared extensions (9/#11/13)
      const thirdDeg = chord.degrees.find((d) => d.role === "third");
      const seventhDeg = chord.degrees.find((d) => d.role === "seventh");
      const extDeg = chord.degrees.find((d) => d.role === "extension");
      if (idx === 0 && plan.entryNote) {
        targetPc = plan.entryNote.pitchClass;
      } else if (idx % 3 === 1 && thirdDeg) {
        targetPc = thirdDeg.pitchClass;
      } else if (idx % 3 === 2 && (extDeg || seventhDeg)) {
        targetPc = (extDeg ?? seventhDeg)!.pitchClass;
      } else if (seventhDeg) {
        targetPc = seventhDeg.pitchClass;
      } else if (thirdDeg) {
        targetPc = thirdDeg.pitchClass;
      }
    } else if (profile === "roots_only") {
      targetPc = chord.rootPitchClass;
    } else {
      // off_grid_outside: pick a non-chord semitone off the chord root (minor 2nd / b2)
      targetPc = mod12(chord.rootPitchClass + 1);
    }

    // Place cleanly in mid guitar register (MIDI 57..72)
    const midi = 60 + ((targetPc - 0 + 12) % 12);
    const offsetMs =
      profile === "off_grid_outside" ? (idx % 2 === 0 ? 58 : -52) : idx % 2 === 0 ? 3 : -3;
    const startSec = Math.max(0.03, relBeat * secPerBeat + offsetMs / 1000);
    const dur = clamp(step * secPerBeat * 0.72, 0.12, 0.7);

    events.push({
      startSec,
      durationSec: dur,
      midi,
      gain: 0.48,
      picked: true,
    });
    maxEnd = Math.max(maxEnd, startSec + dur + 0.25);
  });

  const samples = synthesizeGuitarDiClip(
    {
      sampleRate,
      durationSec: maxEnd,
      noiseFloorAmplitude: 0.0004,
      seed: options.seed ?? 9101,
    },
    events,
  );

  return { samples, sampleRate, durationSec: maxEnd };
}

// ===========================================================================
// 3. LOV-282: Ear-Training Transcription Mode (Hidden Notation + DI Check)
// ===========================================================================

export type EarSpeedPreset = 50 | 75 | 100;

export const EAR_SPEED_PRESETS: readonly EarSpeedPreset[] = [50, 75, 100] as const;

export interface EarTrainingVisibility {
  showStaffAndTab: boolean;
  showHeatmap: boolean;
  showFullPhraseNotes: boolean;
  showStartingNoteOnly: boolean;
  showCoachingTips: boolean;
  isBlind: boolean;
  statusLabel: string;
}

export interface EarTrainingViewFlags {
  startingNoteOnly: boolean;
  isPeeking: boolean;
  isRevealed: boolean;
}

/**
 * Computes strict visibility flags for Ear-Training Mode (LOV-282).
 * Guarantees staff, tab, heatmap, and coaching tips remain completely hidden
 * until hold-to-peek or explicit reveal, while optionally allowing the
 * "Show starting note only" middle-difficulty toggle.
 */
export function resolveEarTrainingVisibility(
  flags: EarTrainingViewFlags,
): EarTrainingVisibility {
  if (flags.isRevealed) {
    return {
      showStaffAndTab: true,
      showHeatmap: true,
      showFullPhraseNotes: true,
      showStartingNoteOnly: false,
      showCoachingTips: true,
      isBlind: false,
      statusLabel: "Answer Revealed",
    };
  }

  if (flags.isPeeking) {
    return {
      showStaffAndTab: true,
      showHeatmap: true,
      showFullPhraseNotes: true,
      showStartingNoteOnly: false,
      showCoachingTips: false,
      isBlind: false,
      statusLabel: "Peeking (Release to Hide)",
    };
  }

  if (flags.startingNoteOnly) {
    return {
      showStaffAndTab: false,
      showHeatmap: false,
      showFullPhraseNotes: false,
      showStartingNoteOnly: true,
      showCoachingTips: false,
      isBlind: true,
      statusLabel: "Ear Mode · Starting Note Hint",
    };
  }

  return {
    showStaffAndTab: false,
    showHeatmap: false,
    showFullPhraseNotes: false,
    showStartingNoteOnly: false,
    showCoachingTips: false,
    isBlind: true,
    statusLabel: "Ear Mode · Fully Blind",
  };
}

export interface EarNoteComparison {
  index: number;
  expectedMidi: number;
  expectedNoteName: string;
  string: number;
  fret: number;
  detectedMidi: number | null;
  detectedNoteName: string | null;
  centsError: number | null;
  timingOffsetMs: number | null;
  matchedPitch: boolean;
  matchedOctavePitch: boolean;
  status: "exact" | "octave_match" | "wrong_pitch" | "missed";
}

export interface EarTrainingEvaluation {
  attemptId: string;
  phraseId: string;
  speedPercent: EarSpeedPreset;
  scoring: AttemptScoringSummary;
  noteMatchPercent: number;
  exactMatches: number;
  totalExpectedNotes: number;
  contourAccuracyPercent: number;
  blindSolve: boolean;
  peeksUsed: number;
  startingNoteHintUsed: boolean;
  noteComparisons: EarNoteComparison[];
  reviewProjection: ReviewScheduleResult;
  coachingSummary: string;
}

/**
 * Evaluates a dry-DI Ear-Training transcription attempt against the hidden phrase
 * at the selected playback speed (50%, 75%, or 100%) and projects the next
 * `ReviewItem` spaced repetition interval.
 */
export function evaluateEarTrainingTake(options: {
  attemptId: string;
  phrase: GeneratedPhrase;
  speedPercent: EarSpeedPreset;
  analysis: TakeAnalysisResult;
  peeksUsed?: number;
  revealedBeforeAttempt?: boolean;
  startingNoteHintUsed?: boolean;
  existingReviewItem?: ReviewItem | null;
  deviceInputLatencyMs?: number;
  scoringConfig?: Partial<ScoringConfig> | null;
  reviewedAtIso?: string;
}): EarTrainingEvaluation {
  const { attemptId, phrase, speedPercent, analysis } = options;
  const config = resolveScoringConfig(options.scoringConfig);
  const peeksUsed = Math.max(0, Math.round(options.peeksUsed ?? 0));
  const revealedBeforeAttempt = Boolean(options.revealedBeforeAttempt);
  const startingNoteHintUsed = Boolean(options.startingNoteHintUsed);

  const expectedNotes = phraseToExpectedNotes(phrase, speedPercent);
  const scoring = alignAndScoreTake({
    attemptId,
    expectedNotes,
    analysis,
    deviceInputLatencyMs: options.deviceInputLatencyMs,
    config,
  });

  const noteComparisons: EarNoteComparison[] = [];
  let exactMatches = 0;

  for (let i = 0; i < scoring.evaluatedNotes.length; i += 1) {
    const ev = scoring.evaluatedNotes[i]!;
    const detPitch = ev.noteResult.detected_pitch;
    const roundedDet = detPitch !== null ? Math.round(detPitch) : null;

    let status: EarNoteComparison["status"] = "missed";
    let matchedPitch = false;
    let matchedOctavePitch = false;

    if (ev.noteResult.detected && detPitch !== null && roundedDet !== null) {
      const absCents = Math.abs((detPitch - ev.expectedMidi) * 100);
      if (absCents <= Math.max(40, config.pitchToleranceCents)) {
        status = "exact";
        matchedPitch = true;
        matchedOctavePitch = true;
        exactMatches += 1;
      } else if (mod12(roundedDet) === mod12(ev.expectedMidi)) {
        status = "octave_match";
        matchedPitch = true;
      } else {
        status = "wrong_pitch";
      }
    }

    noteComparisons.push({
      index: i,
      expectedMidi: ev.expectedMidi,
      expectedNoteName: ev.expectedNoteName,
      string: ev.string,
      fret: ev.fret,
      detectedMidi: roundedDet,
      detectedNoteName: ev.detectedNoteName,
      centsError: ev.noteResult.cents_error,
      timingOffsetMs: ev.noteResult.onset_offset_ms,
      matchedPitch,
      matchedOctavePitch,
      status,
    });
  }

  const totalExpectedNotes = expectedNotes.length;
  const noteMatchPercent =
    totalExpectedNotes > 0
      ? round1((exactMatches / totalExpectedNotes) * 100)
      : 0;

  // Melodic contour accuracy: compare step directions (+1, 0, -1) between adjacent matched notes
  let contourPairs = 0;
  let contourMatches = 0;
  for (let i = 1; i < noteComparisons.length; i += 1) {
    const prev = noteComparisons[i - 1]!;
    const curr = noteComparisons[i]!;
    contourPairs += 1;
    if (prev.detectedMidi !== null && curr.detectedMidi !== null) {
      const expDir = Math.sign(curr.expectedMidi - prev.expectedMidi);
      const detDir = Math.sign(curr.detectedMidi - prev.detectedMidi);
      if (expDir === detDir) {
        contourMatches += 1;
      }
    }
  }
  const contourAccuracyPercent =
    contourPairs > 0 ? round1((contourMatches / contourPairs) * 100) : noteMatchPercent;

  // Compute spaced-repetition score: reflects measured accuracy (with gentle transparency for peeks)
  const peekDiscount = revealedBeforeAttempt ? 10 : Math.min(12, peeksUsed * 4);
  const reviewScore = clamp(
    round1(0.65 * noteMatchPercent + 0.35 * scoring.score.overall - peekDiscount),
    0,
    100,
  );

  const reviewProjection = scheduleReviewItem(
    options.existingReviewItem ?? null,
    reviewScore,
    {
      targetType: "phrase",
      targetId: phrase.id,
      reviewedAtIso: options.reviewedAtIso,
    },
  );

  const blindSolve =
    !revealedBeforeAttempt &&
    peeksUsed === 0 &&
    noteMatchPercent >= 85;

  const coachingSummary = blindSolve
    ? `Blind ear-training solve at ${speedPercent}% speed (${exactMatches}/${totalExpectedNotes} exact notes, ${noteMatchPercent}% match)! Next review in ${reviewProjection.nextIntervalDays}d.`
    : `Matched ${exactMatches}/${totalExpectedNotes} notes (${noteMatchPercent}%) at ${speedPercent}% speed · Contour ${contourAccuracyPercent}%. ${reviewProjection.guidance}`;

  return {
    attemptId,
    phraseId: phrase.id,
    speedPercent,
    scoring,
    noteMatchPercent,
    exactMatches,
    totalExpectedNotes,
    contourAccuracyPercent,
    blindSolve,
    peeksUsed,
    startingNoteHintUsed,
    noteComparisons,
    reviewProjection,
    coachingSummary,
  };
}
