/**
 * Pure-TS Progress Analytics selectors for Guitar Home (Milestone 8 / LOV-275).
 * Computes practice consistency & streaks, 3-clean-pass tempo ceilings,
 * multi-week technique trends, skill balance radar, and weak-spot diagnostics.
 *
 * Zero React, Next.js, DOM, or Node-only dependencies.
 */

import { DEFAULT_SCORING_CONFIG } from "../scoring/config";
import { scoreTimingComponent } from "../scoring/engine";
import type {
  Attempt,
  Drill,
  NoteResult,
  PracticeSession,
  SkillSnapshot,
} from "../schema/entities";
import type {
  AnalyticsAttemptRecord,
  AnalyticsComputationInput,
  CleanTempoCeiling,
  DailyPracticePoint,
  PracticeConsistencyMetrics,
  ProgressAnalyticsSummary,
  SessionLogSummary,
  SkillAxisKey,
  SkillBalanceRadarPoint,
  TechniqueTrendPoint,
  TempoProgressionCue,
  WeakSpotInsight,
} from "./types";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

export const DEFAULT_CLEAN_ACCURACY_THRESHOLD = 85;
export const DEFAULT_REQUIRED_CLEAN_PASSES = 3;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Number(v.toFixed(1));
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function parseIsoMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Extracts a YYYY-MM-DD calendar key in UTC from an ISO timestamp.
 */
export function toUtcDateKey(iso: string): string {
  const ms = parseIsoMs(iso);
  if (ms === 0 && !iso.startsWith("1970-01-01")) {
    return iso.slice(0, 10);
  }
  return new Date(ms).toISOString().slice(0, 10);
}

function addUtcDays(dateKey: string, deltaDays: number): string {
  const ms = Date.parse(`${dateKey}T00:00:00.000Z`);
  return new Date(ms + deltaDays * MS_PER_DAY).toISOString().slice(0, 10);
}

/**
 * Returns the Monday (ISO week start) YYYY-MM-DD for a given YYYY-MM-DD date.
 */
export function getIsoWeekStartKey(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00.000Z`);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diffToMonday);
  return d.toISOString().slice(0, 10);
}

function formatShortDateLabel(dateKey: string): string {
  const parts = dateKey.split("-");
  if (parts.length !== 3) return dateKey;
  const monthNames = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const month = monthNames[monthIdx] ?? parts[1];
  return `${month} ${day}`;
}

/**
 * Estimates effective BPM for an attempt by scaling nominal tempo by playback speed ratio.
 */
export function computeEffectiveBpm(tempo: number, speed: number): number {
  return Math.max(1, Math.round(tempo * clamp(speed, 0.25, 1.0)));
}

/**
 * Inverse of `scoreBendPeakError` when raw per-note bend cents errors aren't attached.
 * 100 -> 0¢, 90 -> 10¢, 0 -> 55¢.
 */
export function estimateBendCentsErrorFromScore(
  bendAccuracy: number,
  toleranceCents = DEFAULT_SCORING_CONFIG.bendPeakToleranceCents,
): number {
  const clamped = clamp(bendAccuracy, 0, 100);
  if (clamped >= 90) {
    return round1(((100 - clamped) / 10) * toleranceCents);
  }
  return round1(toleranceCents + ((90 - clamped) / 90) * 45);
}

/**
 * Extracts measured absolute bend cents error from a take's note results,
 * falling back to the inverse bend_accuracy score when note results are unavailable.
 */
export function extractBendCentsError(
  record: AnalyticsAttemptRecord,
): number | null {
  const isBendTarget =
    record.drill?.type === "bend" ||
    record.attempt.target_id.toLowerCase().includes("bend") ||
    record.score?.bend_accuracy !== null;

  if (!isBendTarget) return null;

  if (record.noteResults && record.noteResults.length > 0) {
    const absErrors = record.noteResults
      .filter(
        (nr): nr is NoteResult & { cents_error: number } =>
          nr.detected && nr.cents_error !== null && nr.confidence >= 0.4,
      )
      .map((nr) => Math.abs(nr.cents_error));

    if (absErrors.length > 0 && record.drill?.type === "bend") {
      return round1(mean(absErrors)!);
    }
  }

  if (
    record.score?.bend_accuracy !== null &&
    record.score?.bend_accuracy !== undefined
  ) {
    return estimateBendCentsErrorFromScore(record.score.bend_accuracy);
  }

  return null;
}

/**
 * Estimates session duration in minutes from explicit start/end timestamps,
 * plan metadata, and contained attempts.
 */
export function estimateSessionDurationMinutes(
  session: PracticeSession,
  sessionAttempts: readonly AnalyticsAttemptRecord[],
): number {
  const startMs = parseIsoMs(session.started_at);
  const planMinutes =
    typeof session.plan_json?.loggedMinutes === "number" &&
    Number.isFinite(session.plan_json.loggedMinutes) &&
    session.plan_json.loggedMinutes > 0
      ? session.plan_json.loggedMinutes
      : null;

  if (session.ended_at) {
    const endMs = parseIsoMs(session.ended_at);
    const diffMin = Math.max(0, (endMs - startMs) / MS_PER_MINUTE);
    const attemptFloor = sessionAttempts.length > 0 ? Math.max(1, sessionAttempts.length * 1.5) : 0;
    const base = Math.max(diffMin, attemptFloor, planMinutes ?? 0);
    return round1(clamp(base, 0, 240));
  }

  // Open session: span from start to latest attempt, with a sensible floor per scored attempt
  if (sessionAttempts.length === 0) {
    return planMinutes ? round1(clamp(planMinutes, 0, 240)) : 0;
  }

  let maxAttemptMs = startMs;
  for (const rec of sessionAttempts) {
    const ms = parseIsoMs(rec.attempt.created_at);
    if (ms > maxAttemptMs) maxAttemptMs = ms;
  }

  const spanMin = Math.max(0, (maxAttemptMs - startMs) / MS_PER_MINUTE);
  const attemptEstimate = sessionAttempts.length * 2;
  return round1(clamp(Math.max(spanMin, attemptEstimate, planMinutes ?? 0), 1, 240));
}

/**
 * Summarizes PracticeSession entries with computed durations and score averages.
 */
export function summarizePracticeSessions(
  sessions: readonly PracticeSession[],
  attempts: readonly AnalyticsAttemptRecord[],
): SessionLogSummary[] {
  const attemptsBySession = new Map<string, AnalyticsAttemptRecord[]>();
  for (const rec of attempts) {
    const list = attemptsBySession.get(rec.attempt.session_id) ?? [];
    list.push(rec);
    attemptsBySession.set(rec.attempt.session_id, list);
  }

  return [...sessions]
    .sort((a, b) => b.started_at.localeCompare(a.started_at))
    .map((session) => {
      const list = attemptsBySession.get(session.id) ?? [];
      const scored = list.filter((r) => r.score !== null);
      const avg = mean(scored.map((r) => r.score!.overall));
      return {
        id: session.id,
        startedAt: session.started_at,
        endedAt: session.ended_at,
        durationMinutes: estimateSessionDurationMinutes(session, list),
        attemptCount: list.length,
        scoredAttemptCount: scored.length,
        averageScore: avg !== null ? round1(avg) : null,
        notes: session.notes,
      };
    });
}

/**
 * Computes weekly practice minutes, prior-week comparison, current & longest streaks,
 * and a 14-day daily activity breakdown.
 */
export function computePracticeConsistency(
  sessions: readonly PracticeSession[],
  attempts: readonly AnalyticsAttemptRecord[],
  nowIso: string = new Date().toISOString(),
): PracticeConsistencyMetrics {
  const todayKey = toUtcDateKey(nowIso);
  const sessionSummaries = summarizePracticeSessions(sessions, attempts);

  const minutesByDate = new Map<string, number>();
  const sessionsByDate = new Map<string, number>();
  const attemptsByDate = new Map<string, number>();

  for (const s of sessionSummaries) {
    if (s.durationMinutes <= 0 && s.attemptCount === 0) continue;
    const dateKey = toUtcDateKey(s.startedAt);
    minutesByDate.set(dateKey, (minutesByDate.get(dateKey) ?? 0) + s.durationMinutes);
    sessionsByDate.set(dateKey, (sessionsByDate.get(dateKey) ?? 0) + 1);
  }

  for (const rec of attempts) {
    const dateKey = toUtcDateKey(rec.attempt.created_at);
    attemptsByDate.set(dateKey, (attemptsByDate.get(dateKey) ?? 0) + 1);
    // Ensure dates with attempts whose session started earlier still count as active days
    if (!minutesByDate.has(dateKey)) {
      minutesByDate.set(dateKey, 2);
    }
  }

  const activeDates = Array.from(
    new Set([...minutesByDate.keys(), ...attemptsByDate.keys()]),
  )
    .filter((d) => d <= todayKey)
    .sort();

  // Compute longest streak
  let longestStreakDays = 0;
  let running = 0;
  let prevDate: string | null = null;
  for (const d of activeDates) {
    if (prevDate !== null && addUtcDays(prevDate, 1) === d) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreakDays) {
      longestStreakDays = running;
    }
    prevDate = d;
  }

  // Compute current streak (active if practiced today OR yesterday)
  const activeSet = new Set(activeDates);
  const practicedToday = activeSet.has(todayKey);
  const yesterdayKey = addUtcDays(todayKey, -1);

  let currentStreakDays = 0;
  let cursor = practicedToday
    ? todayKey
    : activeSet.has(yesterdayKey)
      ? yesterdayKey
      : null;

  while (cursor !== null && activeSet.has(cursor)) {
    currentStreakDays += 1;
    cursor = addUtcDays(cursor, -1);
  }

  // Build 14-day breakdown ending today
  const dailyBreakdown: DailyPracticePoint[] = [];
  let weeklyMinutes = 0;
  let previousWeekMinutes = 0;
  let activeDaysLast7 = 0;

  for (let offset = -13; offset <= 0; offset += 1) {
    const d = addUtcDays(todayKey, offset);
    const mins = round1(minutesByDate.get(d) ?? 0);
    const sessCount = sessionsByDate.get(d) ?? 0;
    const attCount = attemptsByDate.get(d) ?? 0;

    dailyBreakdown.push({
      date: d,
      minutes: mins,
      sessions: sessCount,
      attempts: attCount,
    });

    if (offset >= -6) {
      weeklyMinutes += mins;
      if (mins > 0 || attCount > 0) activeDaysLast7 += 1;
    } else {
      previousWeekMinutes += mins;
    }
  }

  let totalMinutes = 0;
  for (const mins of minutesByDate.values()) {
    totalMinutes += mins;
  }

  return {
    weeklyMinutes: round1(weeklyMinutes),
    previousWeekMinutes: round1(previousWeekMinutes),
    weeklyMinutesDelta: round1(weeklyMinutes - previousWeekMinutes),
    totalMinutes: round1(totalMinutes),
    currentStreakDays,
    longestStreakDays,
    practicedToday,
    activeDaysLast7,
    dailyBreakdown,
  };
}

/**
 * Evaluates the clean tempo progression cue for a sequence of attempts on the same target.
 * Enforces: bump tempo only after `requiredCleanPasses` consecutive clean passes;
 * offer "Retry at 80%" when errors cluster.
 */
export function evaluateTempoProgressionCue(
  targetAttempts: readonly AnalyticsAttemptRecord[],
  options: {
    cleanAccuracyThreshold?: number;
    requiredCleanPasses?: number;
    errorClusterThreshold?: number;
  } = {},
): TempoProgressionCue {
  const cleanThreshold =
    options.cleanAccuracyThreshold ?? DEFAULT_CLEAN_ACCURACY_THRESHOLD;
  const requiredPasses =
    options.requiredCleanPasses ?? DEFAULT_REQUIRED_CLEAN_PASSES;
  const clusterThreshold = options.errorClusterThreshold ?? 72;

  const scoredNewestFirst = targetAttempts
    .filter((r) => r.score !== null)
    .sort((a, b) => b.attempt.created_at.localeCompare(a.attempt.created_at));

  if (scoredNewestFirst.length === 0) {
    return {
      action: "hold_tempo",
      label: "Establish baseline",
      reason: "Record a scored take to unlock clean tempo progression cues.",
      currentTempo: 100,
      currentSpeedPercent: 100,
      recommendedTempo: 100,
      recommendedSpeedPercent: 100,
      consecutiveCleanPasses: 0,
      requiredCleanPasses: requiredPasses,
    };
  }

  const latest = scoredNewestFirst[0]!;
  const currentTempo = Math.round(latest.attempt.tempo);
  const currentSpeedPercent = Math.round(latest.attempt.speed * 100);
  const latestEffectiveBpm = computeEffectiveBpm(
    latest.attempt.tempo,
    latest.attempt.speed,
  );
  const latestScore = latest.score!.overall;

  // Count consecutive clean passes at or above latest effective BPM (within 2 BPM tolerance)
  let consecutiveClean = 0;
  for (const rec of scoredNewestFirst) {
    const eff = computeEffectiveBpm(rec.attempt.tempo, rec.attempt.speed);
    if (rec.score!.overall >= cleanThreshold && eff >= latestEffectiveBpm - 2) {
      consecutiveClean += 1;
    } else {
      break;
    }
  }

  // Check for error clustering: latest take < clusterThreshold OR >= 2 of last 3 takes below 75%
  const recent3 = scoredNewestFirst.slice(0, 3);
  const recentLowCount = recent3.filter((r) => r.score!.overall < 75).length;
  const hasClusteredErrors =
    latestScore < clusterThreshold ||
    (recent3.length >= 2 && recentLowCount >= 2);

  if (consecutiveClean >= requiredPasses) {
    const bumpSpeed =
      currentSpeedPercent < 100
        ? Math.min(100, currentSpeedPercent + 5)
        : 100;
    const bumpTempo =
      currentSpeedPercent < 100 ? currentTempo : currentTempo + 5;
    return {
      action: "bump_tempo",
      label:
        currentSpeedPercent < 100
          ? `Bump to ${bumpSpeed}%`
          : `Bump to ${bumpTempo} BPM`,
      reason: `${consecutiveClean} consecutive clean passes (≥ ${cleanThreshold}%) at ${latestEffectiveBpm} BPM. Ready to increase speed.`,
      currentTempo,
      currentSpeedPercent,
      recommendedTempo: bumpTempo,
      recommendedSpeedPercent: bumpSpeed,
      consecutiveCleanPasses: consecutiveClean,
      requiredCleanPasses: requiredPasses,
    };
  }

  if (hasClusteredErrors) {
    const targetSpeed =
      currentSpeedPercent >= 95
        ? 80
        : Math.max(25, Math.round(currentSpeedPercent * 0.8));
    const targetTempo = Math.max(40, Math.round(currentTempo * 0.8));
    return {
      action: "retry_80",
      label: targetSpeed === 80 ? "Retry at 80%" : `Retry at ${targetSpeed}%`,
      reason: `Errors clustered (latest ${Math.round(latestScore)}%). Drop speed to ${targetSpeed}% to lock in accuracy before speeding up.`,
      currentTempo,
      currentSpeedPercent,
      recommendedTempo: targetTempo,
      recommendedSpeedPercent: targetSpeed,
      consecutiveCleanPasses: 0,
      requiredCleanPasses: requiredPasses,
    };
  }

  const remaining = Math.max(1, requiredPasses - consecutiveClean);
  return {
    action: "hold_tempo",
    label: `Hold (${consecutiveClean}/${requiredPasses} clean)`,
    reason: `Complete ${remaining} more clean pass${remaining === 1 ? "" : "es"} (≥ ${cleanThreshold}%) at ${latestEffectiveBpm} BPM before bumping tempo.`,
    currentTempo,
    currentSpeedPercent,
    recommendedTempo: currentTempo,
    recommendedSpeedPercent: currentSpeedPercent,
    consecutiveCleanPasses: consecutiveClean,
    requiredCleanPasses: requiredPasses,
  };
}

function formatTargetFallbackLabel(
  targetType: Attempt["target_type"],
  targetId: string,
  drill: Drill | null | undefined,
): string {
  if (drill) {
    const names: Record<Drill["type"], string> = {
      bend: "Bend Intonation",
      vibrato: "Vibrato Control",
      legato: "Legato Evenness",
      timing: "Funk Timing & Groove",
      rhythm: "Funk Rhythm Guitar",
      chord_vocabulary: "Fusion Chord Vocabulary",
      call_response: "Call & Response",
      ear: "Ear Training",
    };
    return `${names[drill.type]} (${targetId})`;
  }
  const prefix = targetType.charAt(0).toUpperCase() + targetType.slice(1);
  return `${prefix}: ${targetId}`;
}

/**
 * Computes clean tempo ceilings per target (highest effective BPM achieving
 * >= cleanAccuracyThreshold across >= requiredCleanPasses clean passes).
 */
export function computeCleanTempoCeilings(
  attempts: readonly AnalyticsAttemptRecord[],
  options: {
    cleanAccuracyThreshold?: number;
    requiredCleanPasses?: number;
  } = {},
): CleanTempoCeiling[] {
  const threshold =
    options.cleanAccuracyThreshold ?? DEFAULT_CLEAN_ACCURACY_THRESHOLD;
  const requiredPasses = Math.max(
    1,
    Math.round(options.requiredCleanPasses ?? DEFAULT_REQUIRED_CLEAN_PASSES),
  );

  const grouped = new Map<string, AnalyticsAttemptRecord[]>();
  for (const rec of attempts) {
    if (!rec.score) continue;
    const key = `${rec.attempt.target_type}::${rec.attempt.target_id}`;
    const list = grouped.get(key) ?? [];
    list.push(rec);
    grouped.set(key, list);
  }

  const ceilings: CleanTempoCeiling[] = [];

  for (const records of grouped.values()) {
    const sortedNewest = [...records].sort((a, b) =>
      b.attempt.created_at.localeCompare(a.attempt.created_at),
    );
    const latest = sortedNewest[0]!;
    const drill = sortedNewest.find((r) => r.drill)?.drill ?? null;
    const label =
      sortedNewest.find((r) => r.targetLabel)?.targetLabel ??
      formatTargetFallbackLabel(
        latest.attempt.target_type,
        latest.attempt.target_id,
        drill,
      );

    const cleanPasses = sortedNewest
      .filter((r) => (r.score?.overall ?? 0) >= threshold)
      .map((r) => ({
        effectiveBpm: computeEffectiveBpm(r.attempt.tempo, r.attempt.speed),
        speedPercent: Math.round(r.attempt.speed * 100),
      }))
      .sort((a, b) => b.effectiveBpm - a.effectiveBpm);

    // Monotonic 3-clean-pass rule: the Nth highest clean pass BPM is the highest
    // tempo T where the guitarist achieved >= N clean passes at >= T BPM.
    const ceilingEntry =
      cleanPasses.length >= requiredPasses
        ? cleanPasses[requiredPasses - 1]!
        : null;
    const bestSinglePassBpm = cleanPasses[0]?.effectiveBpm ?? null;

    const cue = evaluateTempoProgressionCue(sortedNewest, {
      cleanAccuracyThreshold: threshold,
      requiredCleanPasses: requiredPasses,
    });

    ceilings.push({
      targetType: latest.attempt.target_type,
      targetId: latest.attempt.target_id,
      label,
      drillType: drill?.type ?? null,
      ceilingBpm: ceilingEntry?.effectiveBpm ?? null,
      ceilingSpeedPercent: ceilingEntry?.speedPercent ?? null,
      bestSinglePassBpm,
      cleanPassCount: cleanPasses.length,
      totalScoredAttempts: sortedNewest.length,
      passesToNextCeiling:
        cue.action === "bump_tempo"
          ? 0
          : Math.max(1, requiredPasses - cue.consecutiveCleanPasses),
      latestScore: round1(latest.score!.overall),
      lastAttemptAt: latest.attempt.created_at,
      cue,
    });
  }

  return ceilings.sort((a, b) => {
    const bpmDiff = (b.ceilingBpm ?? -1) - (a.ceilingBpm ?? -1);
    if (bpmDiff !== 0) return bpmDiff;
    return b.lastAttemptAt.localeCompare(a.lastAttemptAt);
  });
}

/**
 * Computes multi-week trend series for bend cents error, vibrato evenness,
 * timing offset/SD, legato evenness, pitch accuracy, and overall score.
 */
export function computeMultiWeekTrends(
  attempts: readonly AnalyticsAttemptRecord[],
  options: {
    nowIso?: string;
    weeks?: number;
  } = {},
): {
  weeklyTrends: TechniqueTrendPoint[];
  recentAttemptTrends: TechniqueTrendPoint[];
} {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const weeks = Math.max(2, Math.min(26, Math.round(options.weeks ?? 8)));
  const currentWeekStart = getIsoWeekStartKey(toUtcDateKey(nowIso));

  const scored = attempts
    .filter((r) => r.score !== null)
    .sort((a, b) => a.attempt.created_at.localeCompare(b.attempt.created_at));

  // Pre-seed the last N ISO weeks so multi-week charts have consistent x-axis cadence
  const weekOrder: string[] = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    weekOrder.push(addUtcDays(currentWeekStart, -7 * i));
  }

  const byWeek = new Map<string, AnalyticsAttemptRecord[]>();
  for (const wk of weekOrder) {
    byWeek.set(wk, []);
  }

  for (const rec of scored) {
    const wk = getIsoWeekStartKey(toUtcDateKey(rec.attempt.created_at));
    const bucket = byWeek.get(wk);
    if (bucket) {
      bucket.push(rec);
    }
  }

  const summarizeBucket = (
    bucketKey: string,
    label: string,
    records: readonly AnalyticsAttemptRecord[],
  ): TechniqueTrendPoint => {
    const bendCents: number[] = [];
    const bendAcc: number[] = [];
    const vib: number[] = [];
    const timingBias: number[] = [];
    const timingSd: number[] = [];
    const legato: number[] = [];
    const pitch: number[] = [];
    const overall: number[] = [];

    for (const rec of records) {
      const s = rec.score!;
      overall.push(s.overall);
      const bCents = extractBendCentsError(rec);
      if (bCents !== null) bendCents.push(bCents);
      if (s.bend_accuracy !== null) bendAcc.push(s.bend_accuracy);
      if (s.vibrato_score !== null) vib.push(s.vibrato_score);
      if (s.timing_offset_ms !== null) timingBias.push(s.timing_offset_ms);
      if (s.timing_sd_ms !== null) timingSd.push(s.timing_sd_ms);
      if (s.legato_evenness !== null) legato.push(s.legato_evenness);
      if (s.pitch_accuracy !== null) pitch.push(s.pitch_accuracy);
    }

    const avgOrNull = (arr: readonly number[]) => {
      const m = mean(arr);
      return m !== null ? round1(m) : null;
    };

    return {
      bucketKey,
      label,
      sampleCount: records.length,
      bendCentsError: avgOrNull(bendCents),
      bendAccuracy: avgOrNull(bendAcc),
      vibratoEvenness: avgOrNull(vib),
      timingOffsetMs: avgOrNull(timingBias),
      timingSdMs: avgOrNull(timingSd),
      legatoEvenness: avgOrNull(legato),
      pitchAccuracy: avgOrNull(pitch),
      overall: avgOrNull(overall),
    };
  };

  const weeklyTrends = weekOrder.map((wk) =>
    summarizeBucket(wk, formatShortDateLabel(wk), byWeek.get(wk) ?? []),
  );

  // Also expose recent individual scored attempts (up to 16) for immediate intra-week visibility
  const recentAttemptTrends = scored.slice(-16).map((rec, idx) =>
    summarizeBucket(rec.attempt.id, `#${idx + 1}`, [rec]),
  );

  return { weeklyTrends, recentAttemptTrends };
}

/**
 * Computes the 6-axis Skill Balance Radar from SkillSnapshot & AttemptScore history.
 */
export function computeSkillBalanceRadar(
  attempts: readonly AnalyticsAttemptRecord[],
  skillSnapshots: readonly SkillSnapshot[],
): SkillBalanceRadarPoint[] {
  const orderedSnapshots = [...skillSnapshots].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const scoredAttempts = attempts
    .filter((r) => r.score !== null)
    .sort((a, b) => a.attempt.created_at.localeCompare(b.attempt.created_at));

  const collectSkillSeries = (skillKey: string): number[] => {
    const fromSnaps = orderedSnapshots
      .filter((s) => s.skill === skillKey)
      .map((s) => s.value);
    if (fromSnaps.length > 0) return fromSnaps;

    // Fallback to attempt scores directly if snapshots weren't written
    const out: number[] = [];
    for (const rec of scoredAttempts) {
      const sc = rec.score!;
      const val = sc[skillKey as keyof typeof sc];
      if (typeof val === "number" && Number.isFinite(val)) {
        out.push(val);
      }
    }
    return out;
  };

  const recentAverageAndDelta = (
    values: readonly number[],
  ): { value: number; delta: number | null } => {
    if (values.length === 0) return { value: 0, delta: null };
    const recentSlice = values.slice(-5);
    const recentAvg = mean(recentSlice)!;
    if (values.length < 2) {
      return { value: round1(clamp(recentAvg, 0, 100)), delta: null };
    }
    const split = Math.max(1, Math.floor(values.length / 2));
    const earlierAvg = mean(values.slice(0, split))!;
    const laterAvg = mean(values.slice(split))!;
    return {
      value: round1(clamp(recentAvg, 0, 100)),
      delta: round1(laterAvg - earlierAvg),
    };
  };

  const pitchSeries = collectSkillSeries("pitch_accuracy");
  const bendSeries = collectSkillSeries("bend_accuracy");
  const vibratoSeries = collectSkillSeries("vibrato_score");
  const legatoSeries = collectSkillSeries("legato_evenness");
  const harmonySeries = collectSkillSeries("chord_tone_targeting");

  // Timing combines signed offset bias & SD into a 0-100 radar score while displaying raw bias & SD separately
  const timingOffsets = collectSkillSeries("timing_offset_ms");
  const timingSds = collectSkillSeries("timing_sd_ms");
  const timingScoreSeries: number[] = [];
  const pairCount = Math.min(timingOffsets.length, timingSds.length);
  for (let i = 0; i < pairCount; i += 1) {
    timingScoreSeries.push(
      scoreTimingComponent(
        timingOffsets[i]!,
        timingSds[i]!,
        DEFAULT_SCORING_CONFIG,
      ),
    );
  }

  const latestBias =
    timingOffsets.length > 0 ? timingOffsets[timingOffsets.length - 1]! : null;
  const latestSd =
    timingSds.length > 0 ? timingSds[timingSds.length - 1]! : null;

  const pitchStat = recentAverageAndDelta(pitchSeries);
  const bendStat = recentAverageAndDelta(bendSeries);
  const vibratoStat = recentAverageAndDelta(vibratoSeries);
  const timingStat = recentAverageAndDelta(timingScoreSeries);
  const legatoStat = recentAverageAndDelta(legatoSeries);
  const harmonyStat = recentAverageAndDelta(harmonySeries);

  return [
    {
      axis: "pitch",
      label: "Pitch",
      value: pitchStat.value,
      delta: pitchStat.delta,
      rawDisplay:
        pitchSeries.length > 0
          ? `${pitchSeries[pitchSeries.length - 1]!.toFixed(1)}%`
          : "No data",
      sampleCount: pitchSeries.length,
      hasData: pitchSeries.length > 0,
    },
    {
      axis: "bends",
      label: "Bends",
      value: bendStat.value,
      delta: bendStat.delta,
      rawDisplay:
        bendSeries.length > 0
          ? `${bendSeries[bendSeries.length - 1]!.toFixed(1)}/100`
          : "No data",
      sampleCount: bendSeries.length,
      hasData: bendSeries.length > 0,
    },
    {
      axis: "vibrato",
      label: "Vibrato",
      value: vibratoStat.value,
      delta: vibratoStat.delta,
      rawDisplay:
        vibratoSeries.length > 0
          ? `${vibratoSeries[vibratoSeries.length - 1]!.toFixed(1)}/100`
          : "No data",
      sampleCount: vibratoSeries.length,
      hasData: vibratoSeries.length > 0,
    },
    {
      axis: "timing",
      label: "Timing",
      value: timingStat.value,
      delta: timingStat.delta,
      rawDisplay:
        latestBias !== null && latestSd !== null
          ? `${latestBias >= 0 ? "+" : ""}${latestBias.toFixed(1)} ms · SD ${latestSd.toFixed(1)} ms`
          : "No data",
      sampleCount: timingScoreSeries.length,
      hasData: timingScoreSeries.length > 0,
    },
    {
      axis: "legato",
      label: "Legato",
      value: legatoStat.value,
      delta: legatoStat.delta,
      rawDisplay:
        legatoSeries.length > 0
          ? `${legatoSeries[legatoSeries.length - 1]!.toFixed(1)}/100`
          : "No data",
      sampleCount: legatoSeries.length,
      hasData: legatoSeries.length > 0,
    },
    {
      axis: "harmony",
      label: "Harmony",
      value: harmonyStat.value,
      delta: harmonyStat.delta,
      rawDisplay:
        harmonySeries.length > 0
          ? `${harmonySeries[harmonySeries.length - 1]!.toFixed(1)}%`
          : "No data",
      sampleCount: harmonySeries.length,
      hasData: harmonySeries.length > 0,
    },
  ];
}

/**
 * Identifies the player's top recent weak spots from the skill radar
 * so the Daily Plan warm-up targets real bottlenecks.
 */
export function computeWeakSpots(
  radar: readonly SkillBalanceRadarPoint[],
): WeakSpotInsight[] {
  const drillMap: Record<
    SkillAxisKey,
    {
      drillType: "bend" | "vibrato" | "legato" | "timing";
      action: string;
    }
  > = {
    bends: {
      drillType: "bend",
      action: "Run 5 minutes of reference-matched whole-step bends (≤ ±10¢).",
    },
    vibrato: {
      drillType: "vibrato",
      action: "Drill steady 5–6 Hz vibrato cycles with centered pitch.",
    },
    timing: {
      drillType: "timing",
      action: "Lock into 16th-note funk pocket with 1-bar gap-click enabled.",
    },
    legato: {
      drillType: "legato",
      action: "Balance hammer-on/pull-off volume and IOI evenness at 80% speed.",
    },
    pitch: {
      drillType: "bend",
      action: "Warm up with intonation checks and clean fretted note sustains.",
    },
    harmony: {
      drillType: "timing",
      action: "Target chord 3rds and 7ths on beat 1 in Improv Trainer.",
    },
  };

  return radar
    .filter((pt) => pt.hasData)
    .sort((a, b) => a.value - b.value)
    .slice(0, 3)
    .map((pt) => {
      const meta = drillMap[pt.axis];
      return {
        axis: pt.axis,
        drillType: meta.drillType,
        label: pt.label,
        score: pt.value,
        reason: `Recent ${pt.label.toLowerCase()} average is ${pt.value.toFixed(1)}/100 (${pt.rawDisplay}).`,
        recommendedAction: meta.action,
      };
    });
}

/**
 * Top-level selector computing the complete Progress Dashboard state from stored entities.
 */
export function computeProgressAnalytics(
  input: AnalyticsComputationInput,
): ProgressAnalyticsSummary {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const consistency = computePracticeConsistency(
    input.sessions,
    input.attempts,
    nowIso,
  );
  const cleanTempoCeilings = computeCleanTempoCeilings(input.attempts, {
    cleanAccuracyThreshold: input.cleanAccuracyThreshold,
    requiredCleanPasses: input.requiredCleanPasses,
  });
  const { weeklyTrends, recentAttemptTrends } = computeMultiWeekTrends(
    input.attempts,
    { nowIso, weeks: input.trendWeeks },
  );
  const skillRadar = computeSkillBalanceRadar(
    input.attempts,
    input.skillSnapshots,
  );
  const weakSpots = computeWeakSpots(skillRadar);
  const sessions = summarizePracticeSessions(input.sessions, input.attempts);

  const highestCeilingBpm = cleanTempoCeilings.reduce<number | null>(
    (best, item) => {
      if (item.ceilingBpm === null) return best;
      return best === null ? item.ceilingBpm : Math.max(best, item.ceilingBpm);
    },
    null,
  );

  const scoredOveralls = input.attempts
    .filter((a) => a.score !== null)
    .map((a) => a.score!.overall);
  const avgOverall = mean(scoredOveralls);

  return {
    consistency,
    cleanTempoCeilings,
    highestCeilingBpm,
    weeklyTrends,
    recentAttemptTrends,
    skillRadar,
    weakSpots,
    sessions,
    averageOverallScore: avgOverall !== null ? round1(avgOverall) : null,
  };
}
