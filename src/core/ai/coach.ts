/**
 * Pure-TS Measured AI Practice Coach core engine (Milestone 13 / LOV-290).
 *
 * Responsibilities:
 * 1. Assemble verified session telemetry strictly from persisted SQLite data
 *    (`PracticeSession`, `Attempt`, `AttemptScore`, `NoteResult`, `SkillSnapshot`,
 *    and `CleanTempoCeiling`).
 * 2. Define strict Zod schemas for structured AI Practice Coach outputs.
 * 3. Enforce citation & numeric-claim validation so every numeric metric claim
 *    matches a real stored measurement (stripping/rejecting hallucinated numbers).
 * 4. Provide a deterministic telemetry-grounded fallback for offline / local mode.
 *
 * Zero React, Next.js, DOM, or Node-only dependencies.
 */

import { z } from "zod";
import {
  computeCleanTempoCeilings,
  computeEffectiveBpm,
  computeProgressAnalytics,
  estimateSessionDurationMinutes,
  extractBendCentsError,
  toUtcDateKey,
  type AnalyticsAttemptRecord,
  type CleanTempoCeiling,
} from "../analytics";
import {
  ApprovedAIProviderSchema,
  DrillTypeSchema,
  TargetTypeSchema,
  type Drill,
  type NoteResult,
  type PracticeSession,
  type SkillSnapshot,
} from "../schema/entities";

export const CoachMetricUnitSchema = z.enum([
  "cents",
  "ms",
  "bpm",
  "%",
  "/100",
  "min",
  "count",
]);
export type CoachMetricUnit = z.infer<typeof CoachMetricUnitSchema>;

export const CoachMetricSourceSchema = z.enum([
  "attempt_score",
  "note_result",
  "skill_snapshot",
  "clean_tempo_ceiling",
  "practice_session",
]);
export type CoachMetricSource = z.infer<typeof CoachMetricSourceSchema>;

export const CoachDirectionHintSchema = z
  .enum(["flat", "sharp", "early", "late", "steady"])
  .nullable();
export type CoachDirectionHint = z.infer<typeof CoachDirectionHintSchema>;

export const CoachMeasuredMetricSchema = z.object({
  metricId: z.string().min(1),
  label: z.string().min(1),
  value: z.number().finite(),
  unit: CoachMetricUnitSchema,
  source: CoachMetricSourceSchema,
  sourceIds: z.array(z.string().min(1)),
  directionHint: CoachDirectionHintSchema.default(null),
  formatted: z.string().min(1),
});
export type CoachMeasuredMetric = z.infer<typeof CoachMeasuredMetricSchema>;

export const CoachCitationSchema = z.object({
  metricId: z.string().min(1),
  claimedValue: z.number().finite(),
  quote: z.string().min(1).max(220),
});
export type CoachCitation = z.infer<typeof CoachCitationSchema>;

export const CoachClaimItemSchema = z.object({
  title: z.string().min(1).max(140),
  detail: z.string().min(1).max(400),
  citations: z.array(CoachCitationSchema).default([]),
});
export type CoachClaimItem = z.infer<typeof CoachClaimItemSchema>;

export const CoachBottleneckSkillSchema = z.enum([
  "pitch",
  "bends",
  "vibrato",
  "timing",
  "legato",
  "harmony",
  "rhythm",
]);
export type CoachBottleneckSkill = z.infer<typeof CoachBottleneckSkillSchema>;

export const CoachBottleneckItemSchema = z.object({
  skill: CoachBottleneckSkillSchema,
  drillType: DrillTypeSchema,
  title: z.string().min(1).max(140),
  detail: z.string().min(1).max(420),
  citations: z.array(CoachCitationSchema).default([]),
});
export type CoachBottleneckItem = z.infer<typeof CoachBottleneckItemSchema>;

export const CoachPlanBlockKindSchema = z.enum([
  "warmup",
  "repertoire",
  "improv",
  "review",
]);
export type CoachPlanBlockKind = z.infer<typeof CoachPlanBlockKindSchema>;

export const CoachPlanAdjustmentSchema = z.object({
  id: z.string().min(1).max(80),
  blockKind: CoachPlanBlockKindSchema,
  title: z.string().min(1).max(160),
  drillType: DrillTypeSchema.optional(),
  targetType: TargetTypeSchema.optional(),
  targetId: z.string().min(1).optional(),
  targetTempoBpm: z.number().finite().min(30).max(320).nullable().optional(),
  targetSpeedPercent: z.number().finite().min(25).max(100).nullable().optional(),
  durationMinutes: z.number().finite().min(5).max(45).default(10),
  rationale: z.string().min(1).max(420),
  citations: z.array(CoachCitationSchema).default([]),
});
export type CoachPlanAdjustment = z.infer<typeof CoachPlanAdjustmentSchema>;

/**
 * Structured JSON output requested from the swappable `AIProvider`
 * (OpenAI, Google Gemini, xAI/Grok, or local).
 */
export const AICoachRawOutputSchema = z.object({
  headline: z.string().min(1).max(200),
  summary: z.string().min(1).max(900),
  improvements: z.array(CoachClaimItemSchema).max(4).default([]),
  bottlenecks: z.array(CoachBottleneckItemSchema).max(2).default([]),
  nextSessionPlan: z.array(CoachPlanAdjustmentSchema).min(1).max(4),
});
export type AICoachRawOutput = z.infer<typeof AICoachRawOutputSchema>;

export const CoachRejectedClaimSchema = z.object({
  field: z.string().min(1),
  reason: z.string().min(1),
  metricId: z.string().optional(),
  rawValue: z.number().finite().optional(),
  unit: z.string().optional(),
  snippet: z.string().min(1),
});
export type CoachRejectedClaim = z.infer<typeof CoachRejectedClaimSchema>;

export const CoachValidationReportSchema = z.object({
  valid: z.boolean(),
  verifiedCitationCount: z.number().int().nonnegative(),
  rejectedCitationCount: z.number().int().nonnegative(),
  strippedSentenceCount: z.number().int().nonnegative(),
  strippedItemCount: z.number().int().nonnegative(),
  citedMetricIds: z.array(z.string()),
  rejectedClaims: z.array(CoachRejectedClaimSchema),
});
export type CoachValidationReport = z.infer<typeof CoachValidationReportSchema>;

export const PersistedCoachReviewSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1).nullable(),
  sessionDate: z.string().min(1),
  generatedAt: z.string().min(1),
  appliedToTodayPlan: z.boolean().default(true),
  provider: ApprovedAIProviderSchema,
  model: z.string().min(1),
  executionMode: z.enum(["live-api", "dsp-simulated"]),
  usage: z.object({
    id: z.string().min(1),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    costEstimateUsd: z.number().finite().nonnegative(),
  }),
  review: AICoachRawOutputSchema,
  citedMetrics: z.array(CoachMeasuredMetricSchema),
  validation: CoachValidationReportSchema,
});
export type PersistedCoachReview = z.infer<typeof PersistedCoachReviewSchema>;

export interface CoachSkillDeltaSummary {
  skill: string;
  label: string;
  sessionAvg: number | null;
  priorAvg: number | null;
  delta: number | null;
  latestSnapshot: number | null;
  snapshotDate: string | null;
  unit: CoachMetricUnit;
  sampleCount: number;
}

export interface CoachSessionTelemetry {
  sessionId: string | null;
  sessionDate: string;
  generatedAt: string;
  hasMeasuredData: boolean;
  sessionOverview: {
    attemptCount: number;
    scoredAttemptCount: number;
    cleanPassCount: number;
    averageOverall: number | null;
    priorAverageOverall: number | null;
    overallDelta: number | null;
    durationMinutes: number;
  };
  noteAggregates: {
    totalNotes: number;
    detectedNotes: number;
    detectedRatePct: number | null;
    bendNoteCount: number;
    meanSignedBendCents: number | null;
    meanAbsBendCents: number | null;
    meanAbsPitchCents: number | null;
    meanSignedOnsetMs: number | null;
  };
  skillDeltas: CoachSkillDeltaSummary[];
  tempoCeilings: Array<{
    targetType: CleanTempoCeiling["targetType"];
    targetId: string;
    label: string;
    drillType: Drill["type"] | null;
    ceilingBpm: number | null;
    bestSinglePassBpm: number | null;
    cleanPassCount: number;
    latestScore: number;
    cueAction: CleanTempoCeiling["cue"]["action"];
    currentTempo: number;
    currentSpeedPercent: number;
    recommendedTempo: number;
    recommendedSpeedPercent: number;
  }>;
  sessionTargets: Array<{
    targetType: AnalyticsAttemptRecord["attempt"]["target_type"];
    targetId: string;
    label: string;
    drillType: Drill["type"] | null;
    attemptCount: number;
    latestScore: number | null;
    latestTempo: number;
    latestSpeedPercent: number;
  }>;
  metricsCatalog: CoachMeasuredMetric[];
}

export interface BuildCoachTelemetryInput {
  sessions: readonly PracticeSession[];
  attempts: readonly AnalyticsAttemptRecord[];
  skillSnapshots: readonly SkillSnapshot[];
  sessionId?: string | null;
  nowIso?: string;
}

function round1(value: number): number {
  return Number(value.toFixed(1));
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function directionFromSignedCents(val: number): CoachDirectionHint {
  if (val <= -1) return "flat";
  if (val >= 1) return "sharp";
  return "steady";
}

function directionFromSignedMs(val: number): CoachDirectionHint {
  if (val <= -1) return "early";
  if (val >= 1) return "late";
  return "steady";
}

function formatCents(val: number, signed: boolean): string {
  const r = round1(val);
  if (!signed) return `${Math.abs(r).toFixed(1)} cents`;
  if (r <= -1) return `${r.toFixed(1)} cents (${Math.abs(r).toFixed(1)} cents flat)`;
  if (r >= 1) return `+${r.toFixed(1)} cents (${r.toFixed(1)} cents sharp)`;
  return `${r.toFixed(1)} cents (on pitch)`;
}

function formatSignedMs(val: number): string {
  const r = round1(val);
  if (r <= -1) return `${r.toFixed(1)} ms (${Math.abs(r).toFixed(1)} ms early)`;
  if (r >= 1) return `+${r.toFixed(1)} ms (${r.toFixed(1)} ms late)`;
  return `${r.toFixed(1)} ms (on grid)`;
}

function isBendAttempt(rec: AnalyticsAttemptRecord): boolean {
  return (
    rec.drill?.type === "bend" ||
    rec.attempt.target_id.toLowerCase().includes("bend") ||
    (rec.score?.bend_accuracy !== null && rec.score?.bend_accuracy !== undefined)
  );
}

/**
 * Builds the strictly measured session telemetry payload from real stored entities.
 * Every number in `metricsCatalog` traces back to persisted `PracticeSession`,
 * `AttemptScore`, `NoteResult`, `SkillSnapshot`, or `CleanTempoCeiling` rows.
 */
export function buildCoachSessionTelemetry(
  input: BuildCoachTelemetryInput,
): CoachSessionTelemetry {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const sortedSessions = [...input.sessions].sort((a, b) =>
    b.started_at.localeCompare(a.started_at),
  );

  // Select target session: explicit sessionId > latest session with scored attempts > latest session
  let targetSession: PracticeSession | null = null;
  if (input.sessionId) {
    targetSession =
      sortedSessions.find((s) => s.id === input.sessionId) ?? null;
  }
  if (!targetSession) {
    const sessionsWithScored = sortedSessions.filter((s) =>
      input.attempts.some(
        (a) => a.attempt.session_id === s.id && a.score !== null,
      ),
    );
    targetSession = sessionsWithScored[0] ?? sortedSessions[0] ?? null;
  }

  const sessionAttempts = targetSession
    ? input.attempts.filter((a) => a.attempt.session_id === targetSession!.id)
    : [...input.attempts];

  const scoredSessionAttempts = sessionAttempts
    .filter((a) => a.score !== null)
    .sort((a, b) => a.attempt.created_at.localeCompare(b.attempt.created_at));

  const sessionIdSet = new Set(sessionAttempts.map((a) => a.attempt.id));
  const earliestSessionAttemptIso =
    scoredSessionAttempts[0]?.attempt.created_at ??
    targetSession?.started_at ??
    nowIso;

  const priorScoredAttempts = input.attempts
    .filter(
      (a) =>
        a.score !== null &&
        !sessionIdSet.has(a.attempt.id) &&
        a.attempt.created_at <= earliestSessionAttemptIso,
    )
    .sort((a, b) => a.attempt.created_at.localeCompare(b.attempt.created_at));

  const sessionDate = targetSession
    ? toUtcDateKey(targetSession.started_at)
    : scoredSessionAttempts.length > 0
      ? toUtcDateKey(
          scoredSessionAttempts[scoredSessionAttempts.length - 1]!.attempt
            .created_at,
        )
      : toUtcDateKey(nowIso);

  const durationMinutes = targetSession
    ? estimateSessionDurationMinutes(targetSession, sessionAttempts)
    : sessionAttempts.length > 0
      ? round1(sessionAttempts.length * 2)
      : 0;

  const metricsCatalog: CoachMeasuredMetric[] = [];
  const pushMetric = (metric: CoachMeasuredMetric) => {
    const idx = metricsCatalog.findIndex((m) => m.metricId === metric.metricId);
    if (idx >= 0) {
      metricsCatalog[idx] = metric;
    } else {
      metricsCatalog.push(metric);
    }
  };

  // 1. Session overview metrics
  const sessionSourceIds = targetSession
    ? [targetSession.id]
    : sessionAttempts.map((a) => a.attempt.id).slice(0, 8);
  const cleanPasses = scoredSessionAttempts.filter(
    (a) => (a.score?.overall ?? 0) >= 85,
  );
  const avgOverallRaw = mean(scoredSessionAttempts.map((a) => a.score!.overall));
  const avgOverall = avgOverallRaw !== null ? round1(avgOverallRaw) : null;
  const priorAvgOverallRaw = mean(
    priorScoredAttempts.map((a) => a.score!.overall),
  );
  const priorAvgOverall =
    priorAvgOverallRaw !== null ? round1(priorAvgOverallRaw) : null;
  const overallDelta =
    avgOverall !== null && priorAvgOverall !== null
      ? round1(avgOverall - priorAvgOverall)
      : null;

  if (sessionAttempts.length > 0 || durationMinutes > 0) {
    pushMetric({
      metricId: "session.attempts_count",
      label: "Session attempts",
      value: sessionAttempts.length,
      unit: "count",
      source: "practice_session",
      sourceIds: sessionSourceIds,
      directionHint: null,
      formatted: `${sessionAttempts.length} attempts`,
    });
    pushMetric({
      metricId: "session.scored_attempts_count",
      label: "Scored takes",
      value: scoredSessionAttempts.length,
      unit: "count",
      source: "attempt_score",
      sourceIds: scoredSessionAttempts.map((a) => a.attempt.id),
      directionHint: null,
      formatted: `${scoredSessionAttempts.length} scored takes`,
    });
    pushMetric({
      metricId: "session.clean_passes_count",
      label: "Clean passes (≥ 85%)",
      value: cleanPasses.length,
      unit: "count",
      source: "attempt_score",
      sourceIds: cleanPasses.map((a) => a.attempt.id),
      directionHint: null,
      formatted: `${cleanPasses.length} clean passes`,
    });
    if (durationMinutes > 0) {
      pushMetric({
        metricId: "session.duration_minutes",
        label: "Session duration",
        value: durationMinutes,
        unit: "min",
        source: "practice_session",
        sourceIds: sessionSourceIds,
        directionHint: null,
        formatted: `${durationMinutes.toFixed(1)} min`,
      });
    }
    if (avgOverall !== null) {
      pushMetric({
        metricId: "session.avg_overall",
        label: "Session average score",
        value: avgOverall,
        unit: "/100",
        source: "attempt_score",
        sourceIds: scoredSessionAttempts.map((a) => a.attempt.id),
        directionHint: null,
        formatted: `${avgOverall.toFixed(1)}/100`,
      });
    }
    if (overallDelta !== null) {
      pushMetric({
        metricId: "session.overall_delta_vs_prior",
        label: "Overall score change vs prior sessions",
        value: overallDelta,
        unit: "/100",
        source: "attempt_score",
        sourceIds: scoredSessionAttempts.map((a) => a.attempt.id),
        directionHint: null,
        formatted: `${overallDelta >= 0 ? "+" : ""}${overallDelta.toFixed(1)} pts`,
      });
    }
  }

  // 2. NoteResult aggregates
  const allSessionNotes: Array<{ attemptId: string; nr: NoteResult; isBend: boolean }> = [];
  for (const rec of sessionAttempts) {
    const bendFlag = isBendAttempt(rec);
    for (const nr of rec.noteResults ?? []) {
      allSessionNotes.push({ attemptId: rec.attempt.id, nr, isBend: bendFlag });
    }
  }

  const detectedNotes = allSessionNotes.filter((item) => item.nr.detected);
  const detectedRatePct =
    allSessionNotes.length > 0
      ? round1((detectedNotes.length / allSessionNotes.length) * 100)
      : null;

  const bendNotesWithCents = detectedNotes.filter(
    (item) =>
      item.isBend &&
      item.nr.cents_error !== null &&
      Number.isFinite(item.nr.cents_error),
  );
  const nonBendPitchNotes = detectedNotes.filter(
    (item) =>
      !item.isBend &&
      item.nr.cents_error !== null &&
      Number.isFinite(item.nr.cents_error),
  );
  const onsetNotes = detectedNotes.filter(
    (item) =>
      item.nr.onset_offset_ms !== null &&
      Number.isFinite(item.nr.onset_offset_ms),
  );

  const meanSignedBendCentsRaw = mean(
    bendNotesWithCents.map((item) => item.nr.cents_error!),
  );
  const meanSignedBendCents =
    meanSignedBendCentsRaw !== null ? round1(meanSignedBendCentsRaw) : null;

  let meanAbsBendCents: number | null = null;
  if (bendNotesWithCents.length > 0) {
    meanAbsBendCents = round1(
      mean(bendNotesWithCents.map((item) => Math.abs(item.nr.cents_error!)))!,
    );
  } else {
    const fallbackBendCents = scoredSessionAttempts
      .map((rec) => extractBendCentsError(rec))
      .filter((v): v is number => v !== null);
    if (fallbackBendCents.length > 0) {
      meanAbsBendCents = round1(mean(fallbackBendCents)!);
    }
  }

  const meanAbsPitchCentsRaw = mean(
    nonBendPitchNotes.map((item) => Math.abs(item.nr.cents_error!)),
  );
  const meanAbsPitchCents =
    meanAbsPitchCentsRaw !== null ? round1(meanAbsPitchCentsRaw) : null;

  const meanSignedOnsetMsRaw = mean(
    onsetNotes.map((item) => item.nr.onset_offset_ms!),
  );
  const meanSignedOnsetMs =
    meanSignedOnsetMsRaw !== null ? round1(meanSignedOnsetMsRaw) : null;

  if (allSessionNotes.length > 0) {
    pushMetric({
      metricId: "notes.total_count",
      label: "Total evaluated notes",
      value: allSessionNotes.length,
      unit: "count",
      source: "note_result",
      sourceIds: Array.from(new Set(allSessionNotes.map((n) => n.attemptId))),
      directionHint: null,
      formatted: `${allSessionNotes.length} notes`,
    });
    if (detectedRatePct !== null) {
      pushMetric({
        metricId: "notes.detected_rate_pct",
        label: "Note detection rate",
        value: detectedRatePct,
        unit: "%",
        source: "note_result",
        sourceIds: Array.from(new Set(allSessionNotes.map((n) => n.attemptId))),
        directionHint: null,
        formatted: `${detectedRatePct.toFixed(1)}%`,
      });
    }
  }

  if (meanSignedBendCents !== null) {
    pushMetric({
      metricId: "bends.mean_signed_cents",
      label: "Bend mean pitch error (signed)",
      value: meanSignedBendCents,
      unit: "cents",
      source: "note_result",
      sourceIds: Array.from(new Set(bendNotesWithCents.map((n) => n.attemptId))),
      directionHint: directionFromSignedCents(meanSignedBendCents),
      formatted: formatCents(meanSignedBendCents, true),
    });
  }
  if (meanAbsBendCents !== null) {
    pushMetric({
      metricId: "bends.mean_abs_cents",
      label: "Bend mean absolute error",
      value: meanAbsBendCents,
      unit: "cents",
      source: bendNotesWithCents.length > 0 ? "note_result" : "attempt_score",
      sourceIds:
        bendNotesWithCents.length > 0
          ? Array.from(new Set(bendNotesWithCents.map((n) => n.attemptId)))
          : scoredSessionAttempts
              .filter((r) => isBendAttempt(r))
              .map((r) => r.attempt.id),
      directionHint:
        meanSignedBendCents !== null
          ? directionFromSignedCents(meanSignedBendCents)
          : null,
      formatted: formatCents(meanAbsBendCents, false),
    });
  }
  if (meanAbsPitchCents !== null) {
    pushMetric({
      metricId: "pitch.mean_abs_cents",
      label: "Pitch mean absolute error",
      value: meanAbsPitchCents,
      unit: "cents",
      source: "note_result",
      sourceIds: Array.from(new Set(nonBendPitchNotes.map((n) => n.attemptId))),
      directionHint: null,
      formatted: formatCents(meanAbsPitchCents, false),
    });
  }
  if (meanSignedOnsetMs !== null) {
    pushMetric({
      metricId: "notes.mean_onset_offset_ms",
      label: "Note-level mean onset offset",
      value: meanSignedOnsetMs,
      unit: "ms",
      source: "note_result",
      sourceIds: Array.from(new Set(onsetNotes.map((n) => n.attemptId))),
      directionHint: directionFromSignedMs(meanSignedOnsetMs),
      formatted: formatSignedMs(meanSignedOnsetMs),
    });
  }

  // 3. AttemptScore per-skill session averages, prior comparisons, and SkillSnapshots
  const orderedSnapshots = [...input.skillSnapshots].sort((a, b) =>
    a.date.localeCompare(b.date),
  );

  const skillSpecs: Array<{
    scoreKey:
      | "pitch_accuracy"
      | "bend_accuracy"
      | "vibrato_score"
      | "timing_offset_ms"
      | "timing_sd_ms"
      | "legato_evenness"
      | "chord_tone_targeting";
    metricPrefix: string;
    label: string;
    unit: CoachMetricUnit;
    signedMs?: boolean;
  }> = [
    {
      scoreKey: "pitch_accuracy",
      metricPrefix: "pitch.accuracy",
      label: "Pitch accuracy",
      unit: "%",
    },
    {
      scoreKey: "bend_accuracy",
      metricPrefix: "bends.accuracy",
      label: "Bend accuracy",
      unit: "/100",
    },
    {
      scoreKey: "vibrato_score",
      metricPrefix: "vibrato.score",
      label: "Vibrato score",
      unit: "/100",
    },
    {
      scoreKey: "timing_offset_ms",
      metricPrefix: "timing.offset_ms",
      label: "Timing offset bias",
      unit: "ms",
      signedMs: true,
    },
    {
      scoreKey: "timing_sd_ms",
      metricPrefix: "timing.sd_ms",
      label: "Timing consistency SD",
      unit: "ms",
    },
    {
      scoreKey: "legato_evenness",
      metricPrefix: "legato.evenness",
      label: "Legato evenness",
      unit: "/100",
    },
    {
      scoreKey: "chord_tone_targeting",
      metricPrefix: "harmony.chord_tone_targeting",
      label: "Chord-tone targeting",
      unit: "%",
    },
  ];

  const skillDeltas: CoachSkillDeltaSummary[] = [];

  for (const spec of skillSpecs) {
    const sessItems = scoredSessionAttempts.filter(
      (r) => typeof r.score?.[spec.scoreKey] === "number",
    );
    const priorItems = priorScoredAttempts.filter(
      (r) => typeof r.score?.[spec.scoreKey] === "number",
    );
    const snaps = orderedSnapshots.filter((s) => s.skill === spec.scoreKey);
    const latestSnap = snaps.length > 0 ? snaps[snaps.length - 1]! : null;

    const sessAvgRaw = mean(sessItems.map((r) => Number(r.score![spec.scoreKey])));
    const priorAvgRaw = mean(priorItems.map((r) => Number(r.score![spec.scoreKey])));
    const sessAvg = sessAvgRaw !== null ? round1(sessAvgRaw) : null;
    const priorAvg = priorAvgRaw !== null ? round1(priorAvgRaw) : null;
    const delta =
      sessAvg !== null && priorAvg !== null ? round1(sessAvg - priorAvg) : null;

    skillDeltas.push({
      skill: spec.scoreKey,
      label: spec.label,
      sessionAvg: sessAvg,
      priorAvg,
      delta,
      latestSnapshot: latestSnap ? round1(latestSnap.value) : null,
      snapshotDate: latestSnap?.date ?? null,
      unit: spec.unit,
      sampleCount: sessItems.length,
    });

    if (sessAvg !== null) {
      pushMetric({
        metricId: spec.metricPrefix,
        label: `${spec.label} (session avg)`,
        value: sessAvg,
        unit: spec.unit,
        source: "attempt_score",
        sourceIds: sessItems.map((r) => r.attempt.id),
        directionHint: spec.signedMs ? directionFromSignedMs(sessAvg) : null,
        formatted: spec.signedMs
          ? formatSignedMs(sessAvg)
          : spec.unit === "%"
            ? `${sessAvg.toFixed(1)}%`
            : spec.unit === "ms"
              ? `${sessAvg.toFixed(1)} ms`
              : `${sessAvg.toFixed(1)}/100`,
      });
    }

    if (delta !== null) {
      pushMetric({
        metricId: `${spec.metricPrefix}_delta`,
        label: `${spec.label} delta vs prior`,
        value: delta,
        unit: spec.unit,
        source: "attempt_score",
        sourceIds: sessItems.map((r) => r.attempt.id),
        directionHint: null,
        formatted: `${delta >= 0 ? "+" : ""}${delta.toFixed(1)} ${spec.unit}`,
      });
    }

    if (latestSnap) {
      const snapVal = round1(latestSnap.value);
      pushMetric({
        metricId: `snapshot.${spec.scoreKey}.latest`,
        label: `${spec.label} latest snapshot`,
        value: snapVal,
        unit: spec.unit,
        source: "skill_snapshot",
        sourceIds: [latestSnap.id],
        directionHint: spec.signedMs ? directionFromSignedMs(snapVal) : null,
        formatted: spec.signedMs
          ? formatSignedMs(snapVal)
          : spec.unit === "%"
            ? `${snapVal.toFixed(1)}%`
            : spec.unit === "ms"
              ? `${snapVal.toFixed(1)} ms`
              : `${snapVal.toFixed(1)}/100`,
      });
    }
  }

  // 4. Clean tempo ceilings (across full attempt history for accurate 3-clean-pass ceilings)
  const ceilings = computeCleanTempoCeilings(input.attempts);
  const topCeilings = ceilings.slice(0, 8);
  for (const c of topCeilings) {
    const safeId = c.targetId.replace(/[^a-zA-Z0-9_-]/g, "_");
    if (c.ceilingBpm !== null) {
      pushMetric({
        metricId: `ceiling.${safeId}.bpm`,
        label: `${c.label} clean tempo ceiling`,
        value: c.ceilingBpm,
        unit: "bpm",
        source: "clean_tempo_ceiling",
        sourceIds: [c.targetId],
        directionHint: null,
        formatted: `${c.ceilingBpm} BPM`,
      });
    }
    if (c.bestSinglePassBpm !== null) {
      pushMetric({
        metricId: `ceiling.${safeId}.best_single_bpm`,
        label: `${c.label} best clean pass`,
        value: c.bestSinglePassBpm,
        unit: "bpm",
        source: "clean_tempo_ceiling",
        sourceIds: [c.targetId],
        directionHint: null,
        formatted: `${c.bestSinglePassBpm} BPM`,
      });
    }
    pushMetric({
      metricId: `ceiling.${safeId}.clean_passes`,
      label: `${c.label} clean passes`,
      value: c.cleanPassCount,
      unit: "count",
      source: "clean_tempo_ceiling",
      sourceIds: [c.targetId],
      directionHint: null,
      formatted: `${c.cleanPassCount} clean passes`,
    });
    pushMetric({
      metricId: `ceiling.${safeId}.latest_score`,
      label: `${c.label} latest score`,
      value: c.latestScore,
      unit: "/100",
      source: "clean_tempo_ceiling",
      sourceIds: [c.targetId],
      directionHint: null,
      formatted: `${c.latestScore.toFixed(1)}/100`,
    });
    pushMetric({
      metricId: `ceiling.${safeId}.current_tempo`,
      label: `${c.label} current tempo`,
      value: c.cue.currentTempo,
      unit: "bpm",
      source: "clean_tempo_ceiling",
      sourceIds: [c.targetId],
      directionHint: null,
      formatted: `${c.cue.currentTempo} BPM`,
    });
    pushMetric({
      metricId: `ceiling.${safeId}.recommended_tempo`,
      label: `${c.label} recommended tempo`,
      value: c.cue.recommendedTempo,
      unit: "bpm",
      source: "clean_tempo_ceiling",
      sourceIds: [c.targetId],
      directionHint: null,
      formatted: `${c.cue.recommendedTempo} BPM`,
    });
    pushMetric({
      metricId: `ceiling.${safeId}.recommended_speed_pct`,
      label: `${c.label} recommended speed`,
      value: c.cue.recommendedSpeedPercent,
      unit: "%",
      source: "clean_tempo_ceiling",
      sourceIds: [c.targetId],
      directionHint: null,
      formatted: `${c.cue.recommendedSpeedPercent}%`,
    });
  }

  // 5. Individual session attempt scores & tempos
  for (const rec of scoredSessionAttempts.slice(-10)) {
    const safeAtt = rec.attempt.id.replace(/[^a-zA-Z0-9_-]/g, "_");
    const overallVal = round1(rec.score!.overall);
    const effBpm = computeEffectiveBpm(rec.attempt.tempo, rec.attempt.speed);
    pushMetric({
      metricId: `attempt.${safeAtt}.overall`,
      label: `${rec.targetLabel ?? rec.attempt.target_id} overall score`,
      value: overallVal,
      unit: "/100",
      source: "attempt_score",
      sourceIds: [rec.attempt.id],
      directionHint: null,
      formatted: `${overallVal.toFixed(1)}/100`,
    });
    pushMetric({
      metricId: `attempt.${safeAtt}.tempo`,
      label: `${rec.targetLabel ?? rec.attempt.target_id} effective tempo`,
      value: effBpm,
      unit: "bpm",
      source: "attempt_score",
      sourceIds: [rec.attempt.id],
      directionHint: null,
      formatted: `${effBpm} BPM`,
    });
  }

  // 6. Session targets summary
  const targetMap = new Map<
    string,
    {
      targetType: AnalyticsAttemptRecord["attempt"]["target_type"];
      targetId: string;
      label: string;
      drillType: Drill["type"] | null;
      attemptCount: number;
      latestScore: number | null;
      latestTempo: number;
      latestSpeedPercent: number;
      latestAt: string;
    }
  >();
  for (const rec of sessionAttempts) {
    const key = `${rec.attempt.target_type}::${rec.attempt.target_id}`;
    const existing = targetMap.get(key);
    if (!existing || rec.attempt.created_at >= existing.latestAt) {
      targetMap.set(key, {
        targetType: rec.attempt.target_type,
        targetId: rec.attempt.target_id,
        label: rec.targetLabel ?? rec.attempt.target_id,
        drillType: rec.drill?.type ?? existing?.drillType ?? null,
        attemptCount: (existing?.attemptCount ?? 0) + 1,
        latestScore:
          rec.score !== null ? round1(rec.score.overall) : existing?.latestScore ?? null,
        latestTempo: Math.round(rec.attempt.tempo),
        latestSpeedPercent: Math.round(rec.attempt.speed * 100),
        latestAt: rec.attempt.created_at,
      });
    } else {
      existing.attemptCount += 1;
    }
  }

  // Also include weekly consistency minutes/streak from analytics if available
  const analytics = computeProgressAnalytics({
    sessions: input.sessions,
    attempts: input.attempts,
    skillSnapshots: input.skillSnapshots,
    nowIso,
  });
  if (analytics.consistency.weeklyMinutes > 0) {
    pushMetric({
      metricId: "consistency.weekly_minutes",
      label: "Weekly practice minutes",
      value: analytics.consistency.weeklyMinutes,
      unit: "min",
      source: "practice_session",
      sourceIds: sessionSourceIds,
      directionHint: null,
      formatted: `${analytics.consistency.weeklyMinutes.toFixed(1)} min`,
    });
  }
  if (analytics.consistency.currentStreakDays > 0) {
    pushMetric({
      metricId: "consistency.streak_days",
      label: "Current streak days",
      value: analytics.consistency.currentStreakDays,
      unit: "count",
      source: "practice_session",
      sourceIds: sessionSourceIds,
      directionHint: null,
      formatted: `${analytics.consistency.currentStreakDays} days`,
    });
  }

  const hasMeasuredData =
    scoredSessionAttempts.length > 0 ||
    input.skillSnapshots.length > 0 ||
    allSessionNotes.length > 0;

  return {
    sessionId: targetSession?.id ?? null,
    sessionDate,
    generatedAt: nowIso,
    hasMeasuredData,
    sessionOverview: {
      attemptCount: sessionAttempts.length,
      scoredAttemptCount: scoredSessionAttempts.length,
      cleanPassCount: cleanPasses.length,
      averageOverall: avgOverall,
      priorAverageOverall: priorAvgOverall,
      overallDelta,
      durationMinutes,
    },
    noteAggregates: {
      totalNotes: allSessionNotes.length,
      detectedNotes: detectedNotes.length,
      detectedRatePct,
      bendNoteCount: bendNotesWithCents.length,
      meanSignedBendCents,
      meanAbsBendCents,
      meanAbsPitchCents,
      meanSignedOnsetMs,
    },
    skillDeltas,
    tempoCeilings: topCeilings.map((c) => ({
      targetType: c.targetType,
      targetId: c.targetId,
      label: c.label,
      drillType: c.drillType,
      ceilingBpm: c.ceilingBpm,
      bestSinglePassBpm: c.bestSinglePassBpm,
      cleanPassCount: c.cleanPassCount,
      latestScore: c.latestScore,
      cueAction: c.cue.action,
      currentTempo: c.cue.currentTempo,
      currentSpeedPercent: c.cue.currentSpeedPercent,
      recommendedTempo: c.cue.recommendedTempo,
      recommendedSpeedPercent: c.cue.recommendedSpeedPercent,
    })),
    sessionTargets: Array.from(targetMap.values()).map((t) => ({
      targetType: t.targetType,
      targetId: t.targetId,
      label: t.label,
      drillType: t.drillType,
      attemptCount: t.attemptCount,
      latestScore: t.latestScore,
      latestTempo: t.latestTempo,
      latestSpeedPercent: t.latestSpeedPercent,
    })),
    metricsCatalog,
  };
}

// ---------------------------------------------------------------------------
// Citation & Numeric Claim Validation Engine (Zero-Hallucination Guard)
// ---------------------------------------------------------------------------

export interface ExtractedNumericClaim {
  value: number;
  unit: CoachMetricUnit | "hz";
  rawUnit: string;
  snippet: string;
  directionWord: "flat" | "sharp" | "early" | "late" | null;
}

const NUMERIC_METRIC_REGEX =
  /([+-]?\d+(?:\.\d+)?)\s*(cents?|¢|milliseconds?|ms|bpm|%|percent|\/\s*100|hz|minutes?|min\b|pts?\b|points?|passes?)/gi;

function normalizeExtractedUnit(rawUnit: string): CoachMetricUnit | "hz" {
  const u = rawUnit.trim().toLowerCase().replace(/\s+/g, "");
  if (u === "¢" || u.startsWith("cent")) return "cents";
  if (u === "ms" || u.startsWith("millisecond")) return "ms";
  if (u === "bpm") return "bpm";
  if (u === "%" || u === "percent") return "%";
  if (u === "/100" || u === "pt" || u === "pts" || u.startsWith("point")) {
    return "/100";
  }
  if (u === "hz") return "hz";
  if (u === "min" || u.startsWith("minute")) return "min";
  return "count";
}

function detectDirectionWord(context: string): "flat" | "sharp" | "early" | "late" | null {
  const lower = context.toLowerCase();
  if (/\bflat\b|\bunder(?:-?pitch|shot)?\b/.test(lower)) return "flat";
  if (/\bsharp\b|\bover(?:-?pitch|shot)?\b/.test(lower)) return "sharp";
  if (/\bearly\b|\brush(?:ing|ed)?\b|\bahead\b/.test(lower)) return "early";
  if (/\blate\b|\bdrag(?:ging|ged)?\b|\bbehind\b/.test(lower)) return "late";
  return null;
}

/**
 * Extracts explicit numeric metric claims (value + measurement unit) from text.
 */
export function extractNumericClaimsFromText(
  text: string,
): ExtractedNumericClaim[] {
  const claims: ExtractedNumericClaim[] = [];
  NUMERIC_METRIC_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = NUMERIC_METRIC_REGEX.exec(text)) !== null) {
    const rawNum = match[1];
    const rawUnit = match[2];
    if (!rawNum || !rawUnit) continue;
    const value = Number(rawNum);
    if (!Number.isFinite(value)) continue;

    const unit = normalizeExtractedUnit(rawUnit);
    const start = Math.max(0, match.index - 20);
    const end = Math.min(text.length, match.index + match[0].length + 28);
    const snippet = text.slice(start, end).trim();
    const afterWindow = text.slice(
      match.index,
      Math.min(text.length, match.index + match[0].length + 22),
    );
    const directionWord = detectDirectionWord(afterWindow);

    claims.push({
      value,
      unit,
      rawUnit,
      snippet,
      directionWord,
    });
  }

  return claims;
}

function unitsCompatible(
  claimUnit: CoachMetricUnit | "hz",
  metricUnit: CoachMetricUnit,
): boolean {
  if (claimUnit === "hz") return false; // Never measured in current AttemptScore/NoteResult payload
  if (claimUnit === metricUnit) return true;
  // Scores out of 100 are sometimes written with % and vice versa (e.g., 85% / 85/100)
  if (
    (claimUnit === "%" && metricUnit === "/100") ||
    (claimUnit === "/100" && metricUnit === "%")
  ) {
    return true;
  }
  return false;
}

function numericMatchesMetric(
  claimedValue: number,
  metric: CoachMeasuredMetric,
  directionWord: "flat" | "sharp" | "early" | "late" | null,
  tolerance = 0.25,
): { ok: boolean; reason?: string } {
  // Check explicit direction sign consistency when metric has a directionHint
  if (directionWord && metric.directionHint) {
    if (
      (directionWord === "flat" && metric.directionHint === "sharp") ||
      (directionWord === "sharp" && metric.directionHint === "flat") ||
      (directionWord === "early" && metric.directionHint === "late") ||
      (directionWord === "late" && metric.directionHint === "early")
    ) {
      return {
        ok: false,
        reason: `Direction "${directionWord}" contradicts measured "${metric.directionHint}" (${metric.formatted})`,
      };
    }
  }

  // Exact or near-exact match (including sign)
  if (Math.abs(claimedValue - metric.value) <= tolerance) {
    return { ok: true };
  }

  // Magnitude match ONLY when metric is a negative directional measurement (flat/early)
  // and the text does not contradict its sign (e.g., "18 cents flat" for -18.0)
  if (
    metric.value < 0 &&
    claimedValue > 0 &&
    (metric.directionHint === "flat" || metric.directionHint === "early") &&
    Math.abs(claimedValue - Math.abs(metric.value)) <= tolerance
  ) {
    if (directionWord === "sharp" || directionWord === "late") {
      return {
        ok: false,
        reason: `Claimed positive "${directionWord}" contradicts negative measured value ${metric.value}`,
      };
    }
    return { ok: true };
  }

  // Reject inverted sign or mismatched magnitude
  return {
    ok: false,
    reason: `Claimed ${claimedValue} does not match stored ${metric.metricId} (${metric.value} ${metric.unit})`,
  };
}

function isStandardThresholdReference(snippet: string, value: number, unit: CoachMetricUnit | "hz"): boolean {
  const lower = snippet.toLowerCase();
  // Allow explicit Guitar Home rule references like "≥ 85%", "±10 cents target", "3 clean passes", "80% speed"
  if (unit === "%" && value === 85 && /(?:≥|>=|at least|clean|threshold)/.test(lower)) {
    return true;
  }
  if (unit === "cents" && value === 10 && /(?:±|\+\/-|within|target)/.test(lower)) {
    return true;
  }
  if (unit === "ms" && value === 15 && /(?:±|\+\/-|within|target)/.test(lower)) {
    return true;
  }
  if (unit === "count" && value === 3 && /clean\s+pass/.test(lower)) {
    return true;
  }
  return false;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export class CoachCitationValidationError extends Error {
  public readonly report: CoachValidationReport;

  public constructor(message: string, report: CoachValidationReport) {
    super(message);
    this.name = "CoachCitationValidationError";
    this.report = report;
  }
}

export interface ValidateCoachOutputOptions {
  /**
   * "strip" (default): strips invalid citations, unbacked claims, and offending sentences so
   * the returned review is guaranteed 100% grounded in measured telemetry.
   * "reject": throws `CoachCitationValidationError` immediately if any unbacked claim is found.
   */
  mode?: "strip" | "reject";
}

export interface ValidateCoachOutputResult {
  review: AICoachRawOutput;
  validation: CoachValidationReport;
  citedMetrics: CoachMeasuredMetric[];
}

/**
 * Strictly validates every citation and every numeric metric claim in an AI Practice Coach
 * output against the session's verified `CoachSessionTelemetry` catalog.
 *
 * Rejects or strips any claim whose `metricId` or numeric value is not backed by real
 * stored measurements.
 */
export function validateAndSanitizeCoachOutput(
  rawOutput: AICoachRawOutput,
  telemetry: CoachSessionTelemetry,
  options: ValidateCoachOutputOptions = {},
): ValidateCoachOutputResult {
  const mode = options.mode ?? "strip";
  const parsed = AICoachRawOutputSchema.parse(rawOutput);

  const metricsById = new Map<string, CoachMeasuredMetric>();
  for (const m of telemetry.metricsCatalog) {
    metricsById.set(m.metricId, m);
  }

  // Allowed verified tempos & speeds for nextSessionPlan targets
  const allowedPlanTempos = new Set<number>();
  const allowedPlanSpeeds = new Set<number>([75, 80, 85, 90, 100]);
  for (const c of telemetry.tempoCeilings) {
    if (c.ceilingBpm !== null) allowedPlanTempos.add(Math.round(c.ceilingBpm));
    if (c.bestSinglePassBpm !== null) {
      allowedPlanTempos.add(Math.round(c.bestSinglePassBpm));
    }
    allowedPlanTempos.add(Math.round(c.currentTempo));
    allowedPlanTempos.add(Math.round(c.recommendedTempo));
    allowedPlanTempos.add(Math.max(40, Math.round(c.currentTempo * 0.8)));
    allowedPlanTempos.add(Math.round(c.currentTempo + 5));
    allowedPlanSpeeds.add(Math.round(c.currentSpeedPercent));
    allowedPlanSpeeds.add(Math.round(c.recommendedSpeedPercent));
  }
  for (const t of telemetry.sessionTargets) {
    allowedPlanTempos.add(Math.round(t.latestTempo));
    allowedPlanTempos.add(Math.max(40, Math.round(t.latestTempo * 0.8)));
    allowedPlanTempos.add(Math.round(t.latestTempo + 5));
    allowedPlanSpeeds.add(Math.round(t.latestSpeedPercent));
  }

  const rejectedClaims: CoachRejectedClaim[] = [];
  const citedMetricIdSet = new Set<string>();
  let verifiedCitationCount = 0;
  let rejectedCitationCount = 0;
  let strippedSentenceCount = 0;
  let strippedItemCount = 0;

  const isClaimBackedByCatalog = (
    claim: ExtractedNumericClaim,
    extraPlanValues?: { durationMinutes?: number; targetTempoBpm?: number | null; targetSpeedPercent?: number | null },
  ): boolean => {
    if (isStandardThresholdReference(claim.snippet, claim.value, claim.unit)) {
      return true;
    }

    // Check plan-specific target values (duration, verified target BPM/speed)
    if (extraPlanValues) {
      if (
        claim.unit === "min" &&
        extraPlanValues.durationMinutes !== undefined &&
        Math.abs(claim.value - extraPlanValues.durationMinutes) <= 0.5
      ) {
        return true;
      }
      if (
        claim.unit === "bpm" &&
        extraPlanValues.targetTempoBpm != null &&
        Math.abs(claim.value - extraPlanValues.targetTempoBpm) <= 1 &&
        (allowedPlanTempos.size === 0 ||
          Array.from(allowedPlanTempos).some((t) => Math.abs(t - claim.value) <= 1))
      ) {
        return true;
      }
      if (
        claim.unit === "%" &&
        extraPlanValues.targetSpeedPercent != null &&
        Math.abs(claim.value - extraPlanValues.targetSpeedPercent) <= 1 &&
        Array.from(allowedPlanSpeeds).some((s) => Math.abs(s - claim.value) <= 1)
      ) {
        return true;
      }
    }

    for (const metric of telemetry.metricsCatalog) {
      if (!unitsCompatible(claim.unit, metric.unit)) continue;
      const check = numericMatchesMetric(
        claim.value,
        metric,
        claim.directionWord,
      );
      if (check.ok) return true;
    }

    return false;
  };

  const validateCitations = (
    citations: readonly CoachCitation[],
    fieldPath: string,
  ): CoachCitation[] => {
    const validCitations: CoachCitation[] = [];
    for (const cit of citations) {
      const metric = metricsById.get(cit.metricId);
      if (!metric) {
        rejectedCitationCount += 1;
        rejectedClaims.push({
          field: fieldPath,
          metricId: cit.metricId,
          rawValue: cit.claimedValue,
          snippet: cit.quote,
          reason: `Unknown metricId "${cit.metricId}" not present in session telemetry`,
        });
        continue;
      }

      const dirWord = detectDirectionWord(cit.quote);
      const valCheck = numericMatchesMetric(cit.claimedValue, metric, dirWord);
      if (!valCheck.ok) {
        rejectedCitationCount += 1;
        rejectedClaims.push({
          field: fieldPath,
          metricId: cit.metricId,
          rawValue: cit.claimedValue,
          unit: metric.unit,
          snippet: cit.quote,
          reason: valCheck.reason ?? "Citation value mismatch",
        });
        continue;
      }

      // Also verify any numbers inside the citation quote itself
      const quoteNumbers = extractNumericClaimsFromText(cit.quote);
      let quoteInvalidReason: string | null = null;
      for (const qn of quoteNumbers) {
        if (isStandardThresholdReference(qn.snippet, qn.value, qn.unit)) {
          continue;
        }
        const matchesThisMetric =
          unitsCompatible(qn.unit, metric.unit) &&
          numericMatchesMetric(qn.value, metric, qn.directionWord).ok;
        if (!matchesThisMetric && !isClaimBackedByCatalog(qn)) {
          quoteInvalidReason = `Citation quote contains unbacked numeric claim "${qn.value} ${qn.rawUnit}"`;
          break;
        }
      }

      if (quoteInvalidReason) {
        rejectedCitationCount += 1;
        rejectedClaims.push({
          field: fieldPath,
          metricId: cit.metricId,
          rawValue: cit.claimedValue,
          snippet: cit.quote,
          reason: quoteInvalidReason,
        });
        continue;
      }

      verifiedCitationCount += 1;
      citedMetricIdSet.add(metric.metricId);
      validCitations.push(cit);
    }
    return validCitations;
  };

  const checkTextForUnbackedNumbers = (
    text: string,
    fieldPath: string,
    extraPlanValues?: { durationMinutes?: number; targetTempoBpm?: number | null; targetSpeedPercent?: number | null },
  ): ExtractedNumericClaim[] => {
    const extracted = extractNumericClaimsFromText(text);
    const unbacked: ExtractedNumericClaim[] = [];
    for (const claim of extracted) {
      if (!isClaimBackedByCatalog(claim, extraPlanValues)) {
        unbacked.push(claim);
        rejectedClaims.push({
          field: fieldPath,
          rawValue: claim.value,
          unit: claim.rawUnit,
          snippet: claim.snippet,
          reason: `Numeric claim "${claim.value} ${claim.rawUnit}" is not backed by measured session telemetry`,
        });
      }
    }
    return unbacked;
  };

  // 1. Validate & sanitize Improvements
  const sanitizedImprovements: CoachClaimItem[] = [];
  for (let i = 0; i < parsed.improvements.length; i += 1) {
    const item = parsed.improvements[i]!;
    const field = `improvements[${i}]`;
    const validCitations = validateCitations(item.citations, `${field}.citations`);
    const unbackedTitle = checkTextForUnbackedNumbers(item.title, `${field}.title`);
    const unbackedDetail = checkTextForUnbackedNumbers(item.detail, `${field}.detail`);

    const hadCitationsProvided = item.citations.length > 0;
    const allCitationsRejected = hadCitationsProvided && validCitations.length === 0;

    if (
      unbackedTitle.length > 0 ||
      unbackedDetail.length > 0 ||
      allCitationsRejected ||
      (telemetry.hasMeasuredData && validCitations.length === 0)
    ) {
      strippedItemCount += 1;
      if (
        unbackedTitle.length === 0 &&
        unbackedDetail.length === 0 &&
        !allCitationsRejected &&
        telemetry.hasMeasuredData &&
        validCitations.length === 0
      ) {
        rejectedClaims.push({
          field,
          snippet: item.title,
          reason: "Improvement claim lacked a verified telemetry citation",
        });
      }
      continue;
    }

    sanitizedImprovements.push({
      title: item.title,
      detail: item.detail,
      citations: validCitations,
    });
  }

  // 2. Validate & sanitize Bottlenecks (top 1–2)
  const sanitizedBottlenecks: CoachBottleneckItem[] = [];
  for (let i = 0; i < parsed.bottlenecks.length; i += 1) {
    const item = parsed.bottlenecks[i]!;
    const field = `bottlenecks[${i}]`;
    const validCitations = validateCitations(item.citations, `${field}.citations`);
    const unbackedTitle = checkTextForUnbackedNumbers(item.title, `${field}.title`);
    const unbackedDetail = checkTextForUnbackedNumbers(item.detail, `${field}.detail`);

    const hadCitationsProvided = item.citations.length > 0;
    const allCitationsRejected = hadCitationsProvided && validCitations.length === 0;

    if (
      unbackedTitle.length > 0 ||
      unbackedDetail.length > 0 ||
      allCitationsRejected ||
      (telemetry.hasMeasuredData && validCitations.length === 0)
    ) {
      strippedItemCount += 1;
      if (
        unbackedTitle.length === 0 &&
        unbackedDetail.length === 0 &&
        !allCitationsRejected &&
        telemetry.hasMeasuredData &&
        validCitations.length === 0
      ) {
        rejectedClaims.push({
          field,
          snippet: item.title,
          reason: "Bottleneck claim lacked a verified telemetry citation",
        });
      }
      continue;
    }

    sanitizedBottlenecks.push({
      skill: item.skill,
      drillType: item.drillType,
      title: item.title,
      detail: item.detail,
      citations: validCitations,
    });
  }

  // 3. Validate & sanitize Next-Session Plan Adjustments
  const sanitizedPlan: CoachPlanAdjustment[] = [];
  for (let i = 0; i < parsed.nextSessionPlan.length; i += 1) {
    const item = parsed.nextSessionPlan[i]!;
    const field = `nextSessionPlan[${i}]`;
    const validCitations = validateCitations(item.citations, `${field}.citations`);

    // Validate targetTempoBpm against real session/ceiling tempos
    let verifiedTempo = item.targetTempoBpm ?? null;
    if (verifiedTempo !== null && allowedPlanTempos.size > 0) {
      const tempoGrounded = Array.from(allowedPlanTempos).some(
        (t) => Math.abs(t - verifiedTempo!) <= 2,
      );
      if (!tempoGrounded) {
        rejectedClaims.push({
          field: `${field}.targetTempoBpm`,
          rawValue: verifiedTempo,
          unit: "bpm",
          snippet: `${verifiedTempo} BPM`,
          reason: `Recommended tempo ${verifiedTempo} BPM is not anchored to any measured attempt or ceiling tempo`,
        });
        verifiedTempo = null;
      }
    }

    let verifiedSpeed = item.targetSpeedPercent ?? null;
    if (verifiedSpeed !== null) {
      const speedGrounded = Array.from(allowedPlanSpeeds).some(
        (s) => Math.abs(s - verifiedSpeed!) <= 1,
      );
      if (!speedGrounded) {
        rejectedClaims.push({
          field: `${field}.targetSpeedPercent`,
          rawValue: verifiedSpeed,
          unit: "%",
          snippet: `${verifiedSpeed}%`,
          reason: `Recommended speed ${verifiedSpeed}% is not grounded in session progression cues`,
        });
        verifiedSpeed = null;
      }
    }

    const extraPlanValues = {
      durationMinutes: item.durationMinutes,
      targetTempoBpm: verifiedTempo,
      targetSpeedPercent: verifiedSpeed,
    };

    const unbackedTitle = checkTextForUnbackedNumbers(
      item.title,
      `${field}.title`,
      extraPlanValues,
    );

    // Strip any sentences in rationale containing unbacked numbers
    const rationaleSentences = splitSentences(item.rationale);
    const keptRationaleSentences: string[] = [];
    for (const sentence of rationaleSentences) {
      const bad = checkTextForUnbackedNumbers(
        sentence,
        `${field}.rationale`,
        extraPlanValues,
      );
      if (bad.length === 0) {
        keptRationaleSentences.push(sentence);
      } else {
        strippedSentenceCount += 1;
      }
    }

    const safeTitle =
      unbackedTitle.length === 0
        ? item.title
        : item.drillType
          ? `Focused ${item.drillType.replace(/_/g, " ")} block`
          : `Next-session ${item.blockKind} block`;

    const safeRationale =
      keptRationaleSentences.length > 0
        ? keptRationaleSentences.join(" ")
        : validCitations.length > 0
          ? `Grounded in measured ${validCitations.map((c) => c.quote).join("; ")}.`
          : "Focus on clean accuracy before raising tempo.";

    sanitizedPlan.push({
      ...item,
      title: safeTitle,
      targetTempoBpm: verifiedTempo,
      targetSpeedPercent: verifiedSpeed,
      rationale: safeRationale,
      citations: validCitations,
    });
  }

  // 4. Validate & sanitize Headline and Summary (strip any offending sentences)
  const unbackedHeadline = checkTextForUnbackedNumbers(parsed.headline, "headline");
  let sanitizedHeadline = parsed.headline;
  if (unbackedHeadline.length > 0) {
    strippedSentenceCount += 1;
    sanitizedHeadline = telemetry.hasMeasuredData
      ? "Post-session coaching review grounded in your recorded studio telemetry."
      : "Record a scored drill or lesson take to unlock metric-backed AI coaching.";
  }

  const summarySentences = splitSentences(parsed.summary);
  const keptSummarySentences: string[] = [];
  for (const sentence of summarySentences) {
    const bad = checkTextForUnbackedNumbers(sentence, "summary");
    if (bad.length === 0) {
      keptSummarySentences.push(sentence);
    } else {
      strippedSentenceCount += 1;
    }
  }
  const sanitizedSummary =
    keptSummarySentences.length > 0
      ? keptSummarySentences.join(" ")
      : sanitizedBottlenecks[0]?.detail ??
        sanitizedImprovements[0]?.detail ??
        (telemetry.hasMeasuredData
          ? "Review the verified metrics and recommended adjustments below for your next practice session."
          : "No scored takes have been recorded yet. Start with a baseline Bend Intonation or Funk Timing drill.");

  const validation: CoachValidationReport = {
    valid: rejectedClaims.length === 0,
    verifiedCitationCount,
    rejectedCitationCount,
    strippedSentenceCount,
    strippedItemCount,
    citedMetricIds: Array.from(citedMetricIdSet),
    rejectedClaims,
  };

  if (mode === "reject" && !validation.valid) {
    throw new CoachCitationValidationError(
      `AI Coach output contained ${rejectedClaims.length} unbacked metric claim(s): ${rejectedClaims[0]?.reason ?? "validation failed"}`,
      validation,
    );
  }

  const citedMetrics = Array.from(citedMetricIdSet)
    .map((id) => metricsById.get(id))
    .filter((m): m is CoachMeasuredMetric => m !== undefined);

  return {
    review: {
      headline: sanitizedHeadline,
      summary: sanitizedSummary,
      improvements: sanitizedImprovements,
      bottlenecks: sanitizedBottlenecks,
      nextSessionPlan:
        sanitizedPlan.length > 0
          ? sanitizedPlan
          : [
              {
                id: "coach-plan-baseline",
                blockKind: "warmup",
                title: "Baseline Technique Calibration",
                drillType: "bend",
                targetType: "drill",
                targetTempoBpm: null,
                targetSpeedPercent: 80,
                durationMinutes: 10,
                rationale:
                  "Establish verified pitch, bend, and timing metrics before adjusting tempo.",
                citations: [],
              },
            ],
    },
    validation,
    citedMetrics,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Telemetry-Grounded Coach Synthesizer (Offline / Local Fallback)
// ---------------------------------------------------------------------------

/**
 * Generates a concise, 100%-verified `AICoachRawOutput` strictly from `CoachSessionTelemetry`.
 * Used when `allowSimulatedFallback` is enabled or `provider === "local"` without a remote LLM.
 */
export function synthesizeDeterministicCoachOutput(
  telemetry: CoachSessionTelemetry,
): AICoachRawOutput {
  const byId = new Map(telemetry.metricsCatalog.map((m) => [m.metricId, m]));

  if (!telemetry.hasMeasuredData) {
    return {
      headline: "No measured session takes recorded yet",
      summary:
        "Complete at least one scored drill or lesson loop to generate a metric-backed coaching review. Your warm-up plan starts with a Bend Intonation baseline.",
      improvements: [],
      bottlenecks: [],
      nextSessionPlan: [
        {
          id: "coach-warmup-baseline",
          blockKind: "warmup",
          title: "Warm-up: Bend Intonation Calibration",
          drillType: "bend",
          targetType: "drill",
          targetTempoBpm: null,
          targetSpeedPercent: 80,
          durationMinutes: 10,
          rationale:
            "Record a dry-DI bend drill so Guitar Home can measure exact cents error and timing bias.",
          citations: [],
        },
      ],
    };
  }

  const improvements: CoachClaimItem[] = [];
  const bottlenecks: CoachBottleneckItem[] = [];

  // 1. Identify verified improvements
  const cleanPassesMetric = byId.get("session.clean_passes_count");
  const avgOverallMetric = byId.get("session.avg_overall");
  const overallDeltaMetric = byId.get("session.overall_delta_vs_prior");

  if (overallDeltaMetric && overallDeltaMetric.value > 0 && avgOverallMetric) {
    improvements.push({
      title: `Session average climbed to ${avgOverallMetric.value.toFixed(1)}/100`,
      detail: `Overall score improved by +${overallDeltaMetric.value.toFixed(1)} pts compared with earlier sessions, averaging ${avgOverallMetric.value.toFixed(1)}/100.`,
      citations: [
        {
          metricId: avgOverallMetric.metricId,
          claimedValue: avgOverallMetric.value,
          quote: `session averaged ${avgOverallMetric.value.toFixed(1)}/100`,
        },
        {
          metricId: overallDeltaMetric.metricId,
          claimedValue: overallDeltaMetric.value,
          quote: `improved +${overallDeltaMetric.value.toFixed(1)} pts vs prior sessions`,
        },
      ],
    });
  }

  // Positive per-skill deltas
  const positiveSkillKeys: Array<{
    metricId: string;
    deltaId: string;
    label: string;
    lowerIsBetter?: boolean;
  }> = [
    { metricId: "bends.accuracy", deltaId: "bends.accuracy_delta", label: "Bend intonation" },
    { metricId: "vibrato.score", deltaId: "vibrato.score_delta", label: "Vibrato control" },
    { metricId: "legato.evenness", deltaId: "legato.evenness_delta", label: "Legato evenness" },
    { metricId: "pitch.accuracy", deltaId: "pitch.accuracy_delta", label: "Pitch accuracy" },
    {
      metricId: "timing.sd_ms",
      deltaId: "timing.sd_ms_delta",
      label: "Timing consistency SD",
      lowerIsBetter: true,
    },
    {
      metricId: "harmony.chord_tone_targeting",
      deltaId: "harmony.chord_tone_targeting_delta",
      label: "Chord-tone targeting",
    },
  ];

  for (const sk of positiveSkillKeys) {
    if (improvements.length >= 3) break;
    const valM = byId.get(sk.metricId);
    const deltaM = byId.get(sk.deltaId);
    if (!valM || !deltaM) continue;
    const isImproved = sk.lowerIsBetter ? deltaM.value <= -0.5 : deltaM.value >= 1.0;
    if (!isImproved) continue;

    const unitText = valM.unit === "%" ? "%" : valM.unit === "ms" ? " ms" : "/100";
    const deltaUnitText =
      deltaM.unit === "%" ? "%" : deltaM.unit === "ms" ? " ms" : " pts";
    improvements.push({
      title: `${sk.label} tightened (${valM.value.toFixed(1)}${unitText})`,
      detail: sk.lowerIsBetter
        ? `${sk.label} improved to ${valM.value.toFixed(1)} ms (${deltaM.value.toFixed(1)} ms vs prior sessions).`
        : `${sk.label} reached ${valM.value.toFixed(1)}${unitText} (+${deltaM.value.toFixed(1)}${deltaUnitText} vs prior sessions).`,
      citations: [
        {
          metricId: valM.metricId,
          claimedValue: valM.value,
          quote: `${sk.label.toLowerCase()} measured ${valM.value.toFixed(1)}${unitText}`,
        },
        {
          metricId: deltaM.metricId,
          claimedValue: deltaM.value,
          quote: `delta ${deltaM.value >= 0 ? "+" : ""}${deltaM.value.toFixed(1)}${deltaUnitText}`,
        },
      ],
    });
  }

  // Highlight verified clean tempo ceiling or clean passes if room
  const bumpedCeiling = telemetry.tempoCeilings.find(
    (c) => c.ceilingBpm !== null && c.cueAction === "bump_tempo",
  );
  const topCeiling = bumpedCeiling ?? telemetry.tempoCeilings.find((c) => c.ceilingBpm !== null);
  if (topCeiling && improvements.length < 3) {
    const safeId = topCeiling.targetId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const bpmMetric = byId.get(`ceiling.${safeId}.bpm`);
    const passesMetric = byId.get(`ceiling.${safeId}.clean_passes`);
    if (bpmMetric) {
      improvements.push({
        title: `Clean tempo ceiling verified at ${bpmMetric.value} BPM`,
        detail: `${topCeiling.label} locked in a ${bpmMetric.value} BPM clean ceiling${passesMetric ? ` across ${passesMetric.value} clean passes` : ""}.`,
        citations: [
          {
            metricId: bpmMetric.metricId,
            claimedValue: bpmMetric.value,
            quote: `${topCeiling.label} clean ceiling at ${bpmMetric.value} BPM`,
          },
          ...(passesMetric
            ? [
                {
                  metricId: passesMetric.metricId,
                  claimedValue: passesMetric.value,
                  quote: `${passesMetric.value} clean passes`,
                },
              ]
            : []),
        ],
      });
    }
  }

  if (improvements.length === 0 && cleanPassesMetric && cleanPassesMetric.value > 0) {
    improvements.push({
      title: `Logged ${cleanPassesMetric.value} clean pass${cleanPassesMetric.value === 1 ? "" : "es"}`,
      detail: `Recorded ${cleanPassesMetric.value} clean pass${cleanPassesMetric.value === 1 ? "" : "es"} (≥ 85%)${avgOverallMetric ? ` with a ${avgOverallMetric.value.toFixed(1)}/100 session average` : ""}.`,
      citations: [
        {
          metricId: cleanPassesMetric.metricId,
          claimedValue: cleanPassesMetric.value,
          quote: `${cleanPassesMetric.value} clean passes`,
        },
        ...(avgOverallMetric
          ? [
              {
                metricId: avgOverallMetric.metricId,
                claimedValue: avgOverallMetric.value,
                quote: `session averaged ${avgOverallMetric.value.toFixed(1)}/100`,
              },
            ]
          : []),
      ],
    });
  } else if (improvements.length === 0 && avgOverallMetric) {
    improvements.push({
      title: `Established measured baseline at ${avgOverallMetric.value.toFixed(1)}/100`,
      detail: `Captured verified telemetry averaging ${avgOverallMetric.value.toFixed(1)}/100 to guide targeted drill work.`,
      citations: [
        {
          metricId: avgOverallMetric.metricId,
          claimedValue: avgOverallMetric.value,
          quote: `baseline averaged ${avgOverallMetric.value.toFixed(1)}/100`,
        },
      ],
    });
  }

  // 2. Rank candidate bottlenecks (pick top 1–2)
  interface BottleneckCandidate {
    severity: number;
    item: CoachBottleneckItem;
  }
  const candidates: BottleneckCandidate[] = [];

  // Candidate A: Bend intonation (note-level signed cents or bend accuracy)
  const bendSignedM = byId.get("bends.mean_signed_cents");
  const bendAbsM = byId.get("bends.mean_abs_cents");
  const bendAccM = byId.get("bends.accuracy") ?? byId.get("snapshot.bend_accuracy.latest");

  if (bendSignedM && Math.abs(bendSignedM.value) > 8) {
    const dir = bendSignedM.directionHint === "flat" ? "flat" : "sharp";
    const absVal = Math.abs(bendSignedM.value);
    candidates.push({
      severity: Math.min(100, absVal * 3 + (bendAccM ? 100 - bendAccM.value : 20)),
      item: {
        skill: "bends",
        drillType: "bend",
        title: `Bend peaks averaged ${absVal.toFixed(1)} cents ${dir}`,
        detail: `Measured bend notes averaged ${absVal.toFixed(1)} cents ${dir}${bendAccM ? ` (${bendAccM.value.toFixed(1)}/100 bend accuracy)` : ""}. Reference the target pitch before each release.`,
        citations: [
          {
            metricId: bendSignedM.metricId,
            claimedValue: bendSignedM.value,
            quote: `bends averaged ${absVal.toFixed(1)} cents ${dir}`,
          },
          ...(bendAccM
            ? [
                {
                  metricId: bendAccM.metricId,
                  claimedValue: bendAccM.value,
                  quote: `bend accuracy ${bendAccM.value.toFixed(1)}/100`,
                },
              ]
            : []),
        ],
      },
    });
  } else if (bendAccM && bendAccM.value < 85) {
    candidates.push({
      severity: 100 - bendAccM.value + 15,
      item: {
        skill: "bends",
        drillType: "bend",
        title: `Bend intonation at ${bendAccM.value.toFixed(1)}/100`,
        detail: `Bend accuracy measured ${bendAccM.value.toFixed(1)}/100${bendAbsM ? ` with ${bendAbsM.value.toFixed(1)} cents mean error` : ""}. Slow down and lock the target pitch within ±10 cents.`,
        citations: [
          {
            metricId: bendAccM.metricId,
            claimedValue: bendAccM.value,
            quote: `bend accuracy ${bendAccM.value.toFixed(1)}/100`,
          },
          ...(bendAbsM
            ? [
                {
                  metricId: bendAbsM.metricId,
                  claimedValue: bendAbsM.value,
                  quote: `${bendAbsM.value.toFixed(1)} cents mean bend error`,
                },
              ]
            : []),
        ],
      },
    });
  }

  // Candidate B: Timing bias & SD
  const timingBiasM =
    byId.get("timing.offset_ms") ?? byId.get("snapshot.timing_offset_ms.latest");
  const timingSdM =
    byId.get("timing.sd_ms") ?? byId.get("snapshot.timing_sd_ms.latest");

  if (
    (timingSdM && timingSdM.value > 12) ||
    (timingBiasM && Math.abs(timingBiasM.value) > 10)
  ) {
    const dir =
      timingBiasM?.directionHint === "early"
        ? "early"
        : timingBiasM?.directionHint === "late"
          ? "late"
          : "off-grid";
    const sdVal = timingSdM?.value ?? 0;
    const biasAbs = timingBiasM ? Math.abs(timingBiasM.value) : 0;
    candidates.push({
      severity: sdVal * 2.4 + biasAbs * 2.2,
      item: {
        skill: "timing",
        drillType: "timing",
        title: timingSdM
          ? `Timing spread reached ${timingSdM.value.toFixed(1)} ms SD`
          : `Timing bias drifted ${biasAbs.toFixed(1)} ms ${dir}`,
        detail:
          timingBiasM && timingSdM
            ? `Onsets averaged ${biasAbs.toFixed(1)} ms ${dir} with ${timingSdM.value.toFixed(1)} ms SD. Lock pocket consistency with gap-click subdivisions before speeding up.`
            : timingSdM
              ? `Timing consistency measured ${timingSdM.value.toFixed(1)} ms SD. Drill 16th-note subdivisions against a slower click.`
              : `Onsets averaged ${biasAbs.toFixed(1)} ms ${dir}. Lock directly onto the backbeat click.`,
        citations: [
          ...(timingBiasM
            ? [
                {
                  metricId: timingBiasM.metricId,
                  claimedValue: timingBiasM.value,
                  quote: `timing averaged ${biasAbs.toFixed(1)} ms ${dir}`,
                },
              ]
            : []),
          ...(timingSdM
            ? [
                {
                  metricId: timingSdM.metricId,
                  claimedValue: timingSdM.value,
                  quote: `timing SD ${timingSdM.value.toFixed(1)} ms`,
                },
              ]
            : []),
        ],
      },
    });
  }

  // Candidate C: Legato evenness
  const legatoM =
    byId.get("legato.evenness") ?? byId.get("snapshot.legato_evenness.latest");
  if (legatoM && legatoM.value < 85) {
    candidates.push({
      severity: 100 - legatoM.value + 10,
      item: {
        skill: "legato",
        drillType: "legato",
        title: `Legato evenness at ${legatoM.value.toFixed(1)}/100`,
        detail: `Hammer-on and pull-off evenness measured ${legatoM.value.toFixed(1)}/100. Focus on equal note spacing and pull-off articulation at 80% speed.`,
        citations: [
          {
            metricId: legatoM.metricId,
            claimedValue: legatoM.value,
            quote: `legato evenness ${legatoM.value.toFixed(1)}/100`,
          },
        ],
      },
    });
  }

  // Candidate D: Vibrato control
  const vibratoM =
    byId.get("vibrato.score") ?? byId.get("snapshot.vibrato_score.latest");
  if (vibratoM && vibratoM.value < 85) {
    candidates.push({
      severity: 100 - vibratoM.value + 8,
      item: {
        skill: "vibrato",
        drillType: "vibrato",
        title: `Vibrato control scored ${vibratoM.value.toFixed(1)}/100`,
        detail: `Vibrato stability measured ${vibratoM.value.toFixed(1)}/100. Practice synchronized eighth-note and triplet vibrato pulses with even width.`,
        citations: [
          {
            metricId: vibratoM.metricId,
            claimedValue: vibratoM.value,
            quote: `vibrato scored ${vibratoM.value.toFixed(1)}/100`,
          },
        ],
      },
    });
  }

  // Candidate E: Chord-tone targeting / Harmony
  const harmonyM =
    byId.get("harmony.chord_tone_targeting") ??
    byId.get("snapshot.chord_tone_targeting.latest");
  if (harmonyM && harmonyM.value < 85) {
    candidates.push({
      severity: 100 - harmonyM.value + 5,
      item: {
        skill: "harmony",
        drillType: "call_response",
        title: `Chord-tone targeting at ${harmonyM.value.toFixed(1)}%`,
        detail: `Strong-beat chord-tone landings measured ${harmonyM.value.toFixed(1)}%. Drill guide-tone 3rd and 7th resolutions over slow changes.`,
        citations: [
          {
            metricId: harmonyM.metricId,
            claimedValue: harmonyM.value,
            quote: `chord-tone targeting ${harmonyM.value.toFixed(1)}%`,
          },
        ],
      },
    });
  }

  // Candidate F: Pitch accuracy
  const pitchM =
    byId.get("pitch.accuracy") ?? byId.get("snapshot.pitch_accuracy.latest");
  if (pitchM && pitchM.value < 90) {
    candidates.push({
      severity: 100 - pitchM.value + 4,
      item: {
        skill: "pitch",
        drillType: "bend",
        title: `Pitch accuracy measured ${pitchM.value.toFixed(1)}%`,
        detail: `Overall pitch accuracy scored ${pitchM.value.toFixed(1)}%. Check fretting pressure and finger placement close to the fret wire.`,
        citations: [
          {
            metricId: pitchM.metricId,
            claimedValue: pitchM.value,
            quote: `pitch accuracy ${pitchM.value.toFixed(1)}%`,
          },
        ],
      },
    });
  }

  candidates.sort((a, b) => b.severity - a.severity);
  for (const c of candidates.slice(0, 2)) {
    bottlenecks.push(c.item);
  }

  // 3. Build concrete Next-Session Plan adjustments grounded in real ceilings & bottlenecks
  const nextSessionPlan: CoachPlanAdjustment[] = [];
  const primaryBottleneck = bottlenecks[0] ?? null;

  if (primaryBottleneck) {
    const matchingCeiling = telemetry.tempoCeilings.find(
      (c) =>
        c.drillType === primaryBottleneck.drillType ||
        (primaryBottleneck.skill === "bends" &&
          c.targetId.toLowerCase().includes("bend")) ||
        (primaryBottleneck.skill === "timing" &&
          (c.drillType === "timing" || c.drillType === "rhythm")),
    );
    const matchingTarget = telemetry.sessionTargets.find(
      (t) => t.drillType === primaryBottleneck.drillType,
    );
    const recTempo =
      matchingCeiling?.recommendedTempo ??
      (matchingTarget ? Math.max(40, Math.round(matchingTarget.latestTempo * 0.8)) : null);
    const recSpeed = matchingCeiling?.recommendedSpeedPercent ?? 80;

    nextSessionPlan.push({
      id: `coach-plan-warmup-${primaryBottleneck.drillType}`,
      blockKind: "warmup",
      title: `Coach Warm-up: ${primaryBottleneck.title}`,
      drillType: primaryBottleneck.drillType,
      targetType: "drill",
      targetId: matchingCeiling?.targetId ?? matchingTarget?.targetId,
      targetTempoBpm: recTempo,
      targetSpeedPercent: recSpeed,
      durationMinutes: 10,
      rationale: `${primaryBottleneck.detail}${recTempo ? ` Start at ${recTempo} BPM (${recSpeed}% speed) until 3 clean passes (≥ 85%).` : ` Practice at ${recSpeed}% speed until 3 clean passes (≥ 85%).`}`,
      citations: primaryBottleneck.citations,
    });
  }

  // Secondary adjustment: Tempo bump target if any ceiling earned 3 clean passes, else bottleneck #2
  if (bumpedCeiling) {
    const safeId = bumpedCeiling.targetId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const bpmM = byId.get(`ceiling.${safeId}.bpm`);
    const recM = byId.get(`ceiling.${safeId}.recommended_tempo`);
    const kind: CoachPlanBlockKind =
      bumpedCeiling.targetType === "lesson" || bumpedCeiling.targetType === "song"
        ? "repertoire"
        : bumpedCeiling.targetType === "phrase"
          ? "improv"
          : "review";

    nextSessionPlan.push({
      id: `coach-plan-bump-${safeId}`,
      blockKind: kind,
      title: `Tempo Bump: ${bumpedCeiling.label} → ${bumpedCeiling.recommendedTempo} BPM`,
      drillType: bumpedCeiling.drillType ?? undefined,
      targetType: bumpedCeiling.targetType,
      targetId: bumpedCeiling.targetId,
      targetTempoBpm: bumpedCeiling.recommendedTempo,
      targetSpeedPercent: bumpedCeiling.recommendedSpeedPercent,
      durationMinutes: 15,
      rationale: `Verified clean ceiling at ${bumpedCeiling.ceilingBpm} BPM across ${bumpedCeiling.cleanPassCount} clean passes; step up to ${bumpedCeiling.recommendedTempo} BPM next session.`,
      citations: [
        ...(bpmM
          ? [
              {
                metricId: bpmM.metricId,
                claimedValue: bpmM.value,
                quote: `clean ceiling ${bpmM.value} BPM`,
              },
            ]
          : []),
        ...(recM
          ? [
              {
                metricId: recM.metricId,
                claimedValue: recM.value,
                quote: `next target ${recM.value} BPM`,
              },
            ]
          : []),
      ],
    });
  } else if (bottlenecks[1]) {
    const second = bottlenecks[1];
    const matchingCeiling = telemetry.tempoCeilings.find(
      (c) => c.drillType === second.drillType,
    );
    const kind: CoachPlanBlockKind =
      second.skill === "harmony" ? "improv" : "review";
    nextSessionPlan.push({
      id: `coach-plan-secondary-${second.drillType}`,
      blockKind: kind,
      title: `Targeted Focus: ${second.title}`,
      drillType: second.drillType,
      targetType: "drill",
      targetId: matchingCeiling?.targetId,
      targetTempoBpm: matchingCeiling?.recommendedTempo ?? null,
      targetSpeedPercent: matchingCeiling?.recommendedSpeedPercent ?? 80,
      durationMinutes: 10,
      rationale: second.detail,
      citations: second.citations,
    });
  }

  // Ensure at least one plan item exists
  if (nextSessionPlan.length === 0) {
    const firstCeiling = telemetry.tempoCeilings[0];
    nextSessionPlan.push({
      id: "coach-plan-maintain",
      blockKind: "warmup",
      title: firstCeiling
        ? `Maintain & Push: ${firstCeiling.label}`
        : "Maintain Technique Precision",
      drillType: firstCeiling?.drillType ?? "bend",
      targetType: firstCeiling?.targetType ?? "drill",
      targetId: firstCeiling?.targetId,
      targetTempoBpm: firstCeiling?.recommendedTempo ?? null,
      targetSpeedPercent: firstCeiling?.recommendedSpeedPercent ?? 100,
      durationMinutes: 10,
      rationale: avgOverallMetric
        ? `Session averaged ${avgOverallMetric.value.toFixed(1)}/100. Hold clean execution for 3 clean passes before raising tempo.`
        : "Hold clean execution for 3 clean passes before raising tempo.",
      citations: avgOverallMetric
        ? [
            {
              metricId: avgOverallMetric.metricId,
              claimedValue: avgOverallMetric.value,
              quote: `session averaged ${avgOverallMetric.value.toFixed(1)}/100`,
            },
          ]
        : [],
    });
  }

  const headline = primaryBottleneck
    ? `Focus next session on ${primaryBottleneck.title.toLowerCase()}`
    : improvements[0]?.title ?? "Strong session grounded in verified telemetry";

  const summaryParts: string[] = [];
  if (avgOverallMetric) {
    summaryParts.push(
      `Your session averaged ${avgOverallMetric.value.toFixed(1)}/100 across ${telemetry.sessionOverview.scoredAttemptCount} scored take${telemetry.sessionOverview.scoredAttemptCount === 1 ? "" : "s"}.`,
    );
  }
  if (improvements[0]) {
    summaryParts.push(improvements[0].detail);
  }
  if (primaryBottleneck) {
    summaryParts.push(`Top bottleneck: ${primaryBottleneck.detail}`);
  }

  return {
    headline,
    summary: summaryParts.join(" "),
    improvements,
    bottlenecks,
    nextSessionPlan,
  };
}
