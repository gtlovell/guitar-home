/**
 * Pure-TS types for Milestone 8 Progress Analytics & Dashboard selectors.
 * Zero React, Next.js, DOM, or Node-only dependencies.
 */

import type {
  Attempt,
  AttemptScore,
  Drill,
  NoteResult,
  PracticeSession,
  SkillSnapshot,
} from "../schema/entities";

export interface AnalyticsAttemptRecord {
  attempt: Attempt;
  score: AttemptScore | null;
  noteResults?: readonly NoteResult[];
  drill?: Drill | null;
  targetLabel?: string;
}

export interface DailyPracticePoint {
  /** YYYY-MM-DD (UTC) */
  date: string;
  minutes: number;
  sessions: number;
  attempts: number;
}

export interface PracticeConsistencyMetrics {
  weeklyMinutes: number;
  previousWeekMinutes: number;
  weeklyMinutesDelta: number;
  totalMinutes: number;
  currentStreakDays: number;
  longestStreakDays: number;
  practicedToday: boolean;
  activeDaysLast7: number;
  dailyBreakdown: DailyPracticePoint[];
}

export type TempoProgressionAction = "bump_tempo" | "hold_tempo" | "retry_80";

export interface TempoProgressionCue {
  action: TempoProgressionAction;
  label: string;
  reason: string;
  currentTempo: number;
  currentSpeedPercent: number;
  recommendedTempo: number;
  recommendedSpeedPercent: number;
  consecutiveCleanPasses: number;
  requiredCleanPasses: number;
}

export interface CleanTempoCeiling {
  targetType: Attempt["target_type"];
  targetId: string;
  label: string;
  drillType: Drill["type"] | null;
  /** Highest effective BPM (tempo * speed) with >= requiredCleanPasses clean attempts at or above it. Null if < requiredCleanPasses. */
  ceilingBpm: number | null;
  /** Speed percentage associated with the ceiling attempt (25..100), or null if no ceiling yet. */
  ceilingSpeedPercent: number | null;
  /** Highest effective BPM achieved in a single clean pass (even if < 3 passes). */
  bestSinglePassBpm: number | null;
  /** Total clean passes recorded for this target. */
  cleanPassCount: number;
  /** Total scored attempts recorded for this target. */
  totalScoredAttempts: number;
  /** Remaining clean passes needed to unlock or raise the ceiling. */
  passesToNextCeiling: number;
  /** Latest overall score for this target. */
  latestScore: number;
  /** ISO timestamp of the latest attempt. */
  lastAttemptAt: string;
  /** Actionable clean-tempo progression cue. */
  cue: TempoProgressionCue;
}

export interface TechniqueTrendPoint {
  /** Week start date (YYYY-MM-DD) or attempt label */
  bucketKey: string;
  label: string;
  sampleCount: number;
  /** Mean absolute bend peak cents error (lower is better; <= 10c target). */
  bendCentsError: number | null;
  /** Mean bend accuracy score (0-100). */
  bendAccuracy: number | null;
  /** Mean vibrato evenness / quality score (0-100). */
  vibratoEvenness: number | null;
  /** Mean signed timing offset bias in ms (separate from SD). */
  timingOffsetMs: number | null;
  /** Mean timing consistency SD in ms (lower is better). */
  timingSdMs: number | null;
  /** Mean legato evenness score (0-100). */
  legatoEvenness: number | null;
  /** Mean pitch accuracy % (0-100). */
  pitchAccuracy: number | null;
  /** Mean overall score (0-100). */
  overall: number | null;
}

export type SkillAxisKey =
  | "pitch"
  | "bends"
  | "vibrato"
  | "timing"
  | "legato"
  | "harmony";

export interface SkillBalanceRadarPoint {
  axis: SkillAxisKey;
  label: string;
  /** Normalized 0-100 skill value for radar plotting. */
  value: number;
  /** Change vs older half of history (null if insufficient history). */
  delta: number | null;
  /** Raw human-readable latest value (e.g. "+3.2 ms / SD 8.1 ms"). */
  rawDisplay: string;
  sampleCount: number;
  hasData: boolean;
}

export interface WeakSpotInsight {
  axis: SkillAxisKey;
  drillType: "bend" | "vibrato" | "legato" | "timing";
  label: string;
  score: number;
  reason: string;
  recommendedAction: string;
}

export interface SessionLogSummary {
  id: string;
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number;
  attemptCount: number;
  scoredAttemptCount: number;
  averageScore: number | null;
  notes: string | null;
}

export interface ProgressAnalyticsSummary {
  consistency: PracticeConsistencyMetrics;
  cleanTempoCeilings: CleanTempoCeiling[];
  highestCeilingBpm: number | null;
  weeklyTrends: TechniqueTrendPoint[];
  recentAttemptTrends: TechniqueTrendPoint[];
  skillRadar: SkillBalanceRadarPoint[];
  weakSpots: WeakSpotInsight[];
  sessions: SessionLogSummary[];
  averageOverallScore: number | null;
}

export interface AnalyticsComputationInput {
  sessions: readonly PracticeSession[];
  attempts: readonly AnalyticsAttemptRecord[];
  skillSnapshots: readonly SkillSnapshot[];
  /** Reference ISO timestamp (defaults to current time when omitted). */
  nowIso?: string;
  /** Accuracy threshold (0-100) for counting a pass as "clean". Default: 85. */
  cleanAccuracyThreshold?: number;
  /** Required number of clean passes to lock in a clean tempo ceiling. Default: 3. */
  requiredCleanPasses?: number;
  /** Number of weeks to include in multi-week trend buckets. Default: 8. */
  trendWeeks?: number;
}
