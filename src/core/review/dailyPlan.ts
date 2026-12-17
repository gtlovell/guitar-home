/**
 * Pure-TS "Today" Daily Practice Plan & End-of-Session Summary generator (Milestone 8 / LOV-276).
 * Assembles a focused daily session from live persisted history:
 *  1. Warm-up drill (targeting recent weak spots)
 *  2. Repertoire lesson loop (with clean tempo progression cue)
 *  3. Improv block (harmony / phrasing focus)
 *  4. Due spaced-repetition review items (`ReviewItem`)
 *
 * Zero React, Next.js, DOM, or Node-only dependencies.
 */

import type {
  CoachPlanAdjustment,
  PersistedCoachReview,
} from "../ai/coach";
import {
  computeProgressAnalytics,
  evaluateTempoProgressionCue,
  toUtcDateKey,
  type AnalyticsAttemptRecord,
  type TempoProgressionCue,
} from "../analytics";
import type {
  ApprovedAIProvider,
  Drill,
  Lesson,
  Loop,
  Phrase,
  PracticeSession,
  Progression,
  ReviewItem,
  SkillSnapshot,
  Song,
} from "../schema/entities";
import {
  formatReviewInterval,
  sortReviewQueue,
  type ReviewDueStatus,
} from "./spacedRepetition";

export type DailyPlanBlockKind = "warmup" | "repertoire" | "improv" | "review";

export interface DailyPlanBlock {
  id: string;
  order: number;
  kind: DailyPlanBlockKind;
  title: string;
  subtitle: string;
  detail: string;
  durationMinutes: number;
  href: string;
  ctaLabel: string;
  completed: boolean;
  completionSource: "attempt" | "manual" | null;
  targetType?: "drill" | "lesson" | "phrase" | "song";
  targetId?: string;
  tempoCue: TempoProgressionCue | null;
  badgeText: string;
  coachAdjusted?: boolean;
  coachTargetTempoBpm?: number | null;
  coachTargetSpeedPercent?: number | null;
}

export interface DailyPlanCoachAdjustment {
  reviewId: string;
  sessionId: string | null;
  generatedAt: string;
  provider: ApprovedAIProvider;
  model: string;
  headline: string;
  appliedBlockIds: string[];
  adjustments: CoachPlanAdjustment[];
}

export interface DailyReviewQueueEntry {
  reviewItem: ReviewItem;
  label: string;
  status: ReviewDueStatus;
  isDue: boolean;
  overdueDays: number;
  intervalLabel: string;
  href: string;
  retry80Href: string;
  completedToday: boolean;
  tempoCue: TempoProgressionCue;
}

export interface DailyPracticePlan {
  date: string;
  totalPlannedMinutes: number;
  completedBlockCount: number;
  totalBlockCount: number;
  progressPercent: number;
  weakSpotSummary: string;
  blocks: DailyPlanBlock[];
  dueReviews: DailyReviewQueueEntry[];
  upcomingReviews: DailyReviewQueueEntry[];
  coachAdjustment: DailyPlanCoachAdjustment | null;
}

export interface UpdatedReviewScheduleRow {
  id: string;
  targetType: ReviewItem["target_type"];
  targetId: string;
  label: string;
  lastScore: number | null;
  intervalLabel: string;
  dueAt: string;
  ease: number;
  reviewedToday: boolean;
}

export interface EndOfSessionSummary {
  date: string;
  sessionId: string | null;
  sessionClosed: boolean;
  totalMinutesToday: number;
  attemptsToday: number;
  scoredAttemptsToday: number;
  cleanPassesToday: number;
  averageScoreToday: number | null;
  currentStreakDays: number;
  keyWins: string[];
  updatedSchedule: UpdatedReviewScheduleRow[];
  notes: string | null;
}

export interface DailyPlanBuilderInput {
  sessions: readonly PracticeSession[];
  attempts: readonly AnalyticsAttemptRecord[];
  skillSnapshots: readonly SkillSnapshot[];
  reviewItems: readonly ReviewItem[];
  drills: readonly Drill[];
  songs: readonly Song[];
  lessons: readonly Lesson[];
  loops: readonly Loop[];
  progressions: readonly Progression[];
  phrases: readonly Phrase[];
  /** Block IDs manually checked off in today's session plan_json. */
  manualCompletedBlockIds?: readonly string[];
  /** Optional applied AI Practice Coach review whose nextSessionPlan feeds into Today's blocks. */
  coachReview?: PersistedCoachReview | null;
  nowIso?: string;
}

const DRILL_TAB_LABELS: Record<
  | "bend"
  | "vibrato"
  | "legato"
  | "timing"
  | "rhythm"
  | "chord_vocabulary"
  | "call_response"
  | "ear",
  string
> = {
  bend: "Bend Intonation",
  vibrato: "Vibrato Control",
  legato: "Legato Evenness",
  timing: "Funk Timing & Groove",
  rhythm: "Funk Rhythm Guitar",
  chord_vocabulary: "Fusion Chord Vocabulary",
  call_response: "Call & Response",
  ear: "Ear Training",
};

function resolveTargetLabel(
  targetType: ReviewItem["target_type"],
  targetId: string,
  lookups: {
    drillsById: Map<string, Drill>;
    songsById: Map<string, Song>;
    lessonsById: Map<string, Lesson>;
    phrasesById: Map<string, Phrase>;
    progressionsById: Map<string, Progression>;
  },
): string {
  if (targetType === "drill") {
    const drill = lookups.drillsById.get(targetId);
    if (drill) {
      const base =
        DRILL_TAB_LABELS[drill.type as keyof typeof DRILL_TAB_LABELS] ??
        drill.type;
      return `${base} · ${targetId.replace(/^drill-/, "")}`;
    }
    if (targetId.includes("bend")) return `Bend Drill · ${targetId}`;
    if (targetId.includes("vibrato")) return `Vibrato Drill · ${targetId}`;
    if (targetId.includes("legato")) return `Legato Drill · ${targetId}`;
    if (targetId.includes("timing")) return `Timing Drill · ${targetId}`;
    if (targetId.includes("call-response") || targetId.includes("call_response")) {
      return `Call & Response · ${targetId}`;
    }
    if (targetId.includes("ear")) return `Ear Training · ${targetId}`;
    return `Drill · ${targetId}`;
  }
  if (targetType === "lesson") {
    const lesson = lookups.lessonsById.get(targetId);
    return lesson ? `Lesson: ${lesson.title}` : `Lesson · ${targetId}`;
  }
  if (targetType === "song") {
    const song = lookups.songsById.get(targetId);
    return song ? `Song: ${song.title}` : `Song · ${targetId}`;
  }
  const phrase = lookups.phrasesById.get(targetId);
  if (phrase) {
    const prog = lookups.progressionsById.get(phrase.progression_id);
    return prog
      ? `Phrase (${phrase.style} · ${prog.name})`
      : `Phrase (${phrase.style} · ${phrase.position})`;
  }
  return `Phrase · ${targetId}`;
}

function inferDrillTab(
  targetId: string,
  drill?: Drill | null,
): "bend" | "vibrato" | "legato" | "timing" {
  if (drill) {
    if (
      drill.type === "bend" ||
      drill.type === "vibrato" ||
      drill.type === "legato" ||
      drill.type === "timing"
    ) {
      return drill.type;
    }
  }
  const lower = targetId.toLowerCase();
  if (lower.includes("vibrato")) return "vibrato";
  if (lower.includes("legato")) return "legato";
  if (lower.includes("timing") || lower.includes("groove") || lower.includes("funk")) {
    return "timing";
  }
  return "bend";
}

function buildTargetHref(
  targetType: ReviewItem["target_type"],
  targetId: string,
  drill: Drill | null | undefined,
  speedPercent?: number,
): string {
  const speedQuery =
    speedPercent && speedPercent < 100 ? `&speed=${speedPercent}` : "";
  if (targetType === "drill") {
    if (
      drill?.type === "call_response" ||
      targetId.toLowerCase().includes("call-response") ||
      targetId.toLowerCase().includes("call_response")
    ) {
      return `/improv?mode=call-response${speedQuery}`;
    }
    if (drill?.type === "ear" || targetId.toLowerCase().includes("drill-ear")) {
      return `/improv?mode=ear${speedQuery}`;
    }
    const tab = inferDrillTab(targetId, drill);
    return `/drills?tab=${tab}${speedQuery}`;
  }
  if (targetType === "phrase") {
    return speedPercent && speedPercent < 100
      ? `/improv?speed=${speedPercent}`
      : "/improv";
  }
  return speedPercent && speedPercent < 100
    ? `/songs?speed=${speedPercent}`
    : "/songs";
}

function buildCoachAdjustmentHref(
  adj: CoachPlanAdjustment,
  fallbackHref: string,
): string {
  const params = new URLSearchParams();
  if (adj.targetTempoBpm !== null && adj.targetTempoBpm !== undefined) {
    params.set("tempo", String(Math.round(adj.targetTempoBpm)));
  }
  if (
    adj.targetSpeedPercent !== null &&
    adj.targetSpeedPercent !== undefined &&
    adj.targetSpeedPercent < 100
  ) {
    params.set("speed", String(Math.round(adj.targetSpeedPercent)));
  }
  const extraQuery = params.toString();

  if (adj.drillType) {
    if (adj.drillType === "call_response") {
      return extraQuery
        ? `/improv?mode=call-response&${extraQuery}`
        : "/improv?mode=call-response";
    }
    if (adj.drillType === "ear") {
      return extraQuery ? `/improv?mode=ear&${extraQuery}` : "/improv?mode=ear";
    }
    return extraQuery
      ? `/drills?tab=${adj.drillType}&${extraQuery}`
      : `/drills?tab=${adj.drillType}`;
  }

  if (adj.targetType === "phrase") {
    return extraQuery ? `/improv?${extraQuery}` : "/improv";
  }
  if (adj.targetType === "lesson" || adj.targetType === "song") {
    return extraQuery ? `/songs?${extraQuery}` : "/songs";
  }

  if (!extraQuery) return fallbackHref;
  return fallbackHref.includes("?")
    ? `${fallbackHref}&${extraQuery}`
    : `${fallbackHref}?${extraQuery}`;
}

function applyCoachAdjustmentToBlock(
  block: DailyPlanBlock,
  adj: CoachPlanAdjustment,
): DailyPlanBlock {
  const drillLabel = adj.drillType
    ? DRILL_TAB_LABELS[adj.drillType] ?? adj.drillType
    : null;
  const tempoSuffixParts: string[] = [];
  if (adj.targetTempoBpm !== null && adj.targetTempoBpm !== undefined) {
    tempoSuffixParts.push(`${Math.round(adj.targetTempoBpm)} BPM`);
  }
  if (
    adj.targetSpeedPercent !== null &&
    adj.targetSpeedPercent !== undefined
  ) {
    tempoSuffixParts.push(`${Math.round(adj.targetSpeedPercent)}% speed`);
  }
  const tempoSuffix =
    tempoSuffixParts.length > 0 ? ` · ${tempoSuffixParts.join(" · ")}` : "";

  const ctaLabel =
    adj.targetTempoBpm !== null && adj.targetTempoBpm !== undefined
      ? `Practice @ ${Math.round(adj.targetTempoBpm)} BPM`
      : adj.targetSpeedPercent !== null &&
          adj.targetSpeedPercent !== undefined &&
          adj.targetSpeedPercent < 100
        ? `Practice at ${Math.round(adj.targetSpeedPercent)}%`
        : drillLabel
          ? `Open ${drillLabel}`
          : block.ctaLabel;

  return {
    ...block,
    title: adj.title,
    subtitle: `Coach Plan · ${drillLabel ?? block.kind}${tempoSuffix}`,
    detail: adj.rationale,
    durationMinutes: Math.max(5, Math.round(adj.durationMinutes)),
    href: buildCoachAdjustmentHref(adj, block.href),
    ctaLabel,
    targetType: adj.targetType ?? block.targetType,
    targetId: adj.targetId ?? block.targetId,
    badgeText:
      adj.targetTempoBpm !== null && adj.targetTempoBpm !== undefined
        ? `Coach · ${Math.round(adj.targetTempoBpm)} BPM`
        : "Coach Plan",
    coachAdjusted: true,
    coachTargetTempoBpm: adj.targetTempoBpm ?? null,
    coachTargetSpeedPercent: adj.targetSpeedPercent ?? null,
  };
}

/**
 * Generates the personalized "Today" Daily Practice Plan and End-of-Session Summary.
 */
export function buildDailyPracticePlan(input: DailyPlanBuilderInput): {
  plan: DailyPracticePlan;
  summary: EndOfSessionSummary;
} {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const todayDate = toUtcDateKey(nowIso);
  const manualSet = new Set(input.manualCompletedBlockIds ?? []);

  const analytics = computeProgressAnalytics({
    sessions: input.sessions,
    attempts: input.attempts,
    skillSnapshots: input.skillSnapshots,
    nowIso,
  });

  const drillsById = new Map(input.drills.map((d) => [d.id, d]));
  const songsById = new Map(input.songs.map((s) => [s.id, s]));
  const lessonsById = new Map(input.lessons.map((l) => [l.id, l]));
  const phrasesById = new Map(input.phrases.map((p) => [p.id, p]));
  const progressionsById = new Map(input.progressions.map((p) => [p.id, p]));
  const lookups = {
    drillsById,
    songsById,
    lessonsById,
    phrasesById,
    progressionsById,
  };

  const attemptsToday = input.attempts.filter(
    (a) => toUtcDateKey(a.attempt.created_at) === todayDate,
  );
  const scoredToday = attemptsToday.filter((a) => a.score !== null);

  // Group attempts by target for tempo progression cue evaluation
  const attemptsByTarget = new Map<string, AnalyticsAttemptRecord[]>();
  for (const rec of input.attempts) {
    const key = `${rec.attempt.target_type}::${rec.attempt.target_id}`;
    const list = attemptsByTarget.get(key) ?? [];
    list.push(rec);
    attemptsByTarget.set(key, list);
  }

  // 1. Warm-up Drill Block — auto-targeted to recent weak spot
  const topWeakSpot = analytics.weakSpots[0] ?? null;
  const warmupDrillType: "bend" | "vibrato" | "legato" | "timing" =
    topWeakSpot?.drillType ?? "bend";

  const matchingWarmupAttempts = input.attempts.filter(
    (a) =>
      a.attempt.target_type === "drill" &&
      inferDrillTab(a.attempt.target_id, a.drill ?? drillsById.get(a.attempt.target_id)) ===
        warmupDrillType,
  );
  const warmupCue =
    matchingWarmupAttempts.length > 0
      ? evaluateTempoProgressionCue(matchingWarmupAttempts)
      : null;

  const warmupAttemptDoneToday = attemptsToday.some(
    (a) =>
      a.attempt.target_type === "drill" &&
      inferDrillTab(a.attempt.target_id, a.drill ?? drillsById.get(a.attempt.target_id)) ===
        warmupDrillType,
  );
  const warmupCompleted = warmupAttemptDoneToday || manualSet.has("block-warmup");
  const warmupSpeedParam =
    warmupCue?.action === "retry_80"
      ? `&speed=${warmupCue.recommendedSpeedPercent}`
      : "";

  const warmupBlock: DailyPlanBlock = {
    id: "block-warmup",
    order: 1,
    kind: "warmup",
    title: `Warm-up: ${DRILL_TAB_LABELS[warmupDrillType]}`,
    subtitle: topWeakSpot
      ? `Weak-spot focus · ${topWeakSpot.label} (${topWeakSpot.score.toFixed(0)}/100)`
      : "Baseline technique calibration",
    detail: topWeakSpot
      ? `${topWeakSpot.reason} ${topWeakSpot.recommendedAction}`
      : "Whole-step B/G-string bend intonation within ±10 cents and steady 5–6 Hz vibrato.",
    durationMinutes: 10,
    href: `/drills?tab=${warmupDrillType}${warmupSpeedParam}`,
    ctaLabel:
      warmupCue?.action === "retry_80"
        ? `Retry at ${warmupCue.recommendedSpeedPercent}%`
        : `Open ${DRILL_TAB_LABELS[warmupDrillType]}`,
    completed: warmupCompleted,
    completionSource: warmupAttemptDoneToday
      ? "attempt"
      : manualSet.has("block-warmup")
        ? "manual"
        : null,
    targetType: "drill",
    targetId: matchingWarmupAttempts[0]?.attempt.target_id,
    tempoCue: warmupCue,
    badgeText: topWeakSpot ? `Weak spot: ${topWeakSpot.label}` : "Warm-up",
  };

  // 2. Repertoire Lesson Loop Block
  const activeLoop = input.loops[0] ?? null;
  const activeLesson = input.lessons[0] ?? null;
  const activeSong = activeLoop
    ? songsById.get(activeLoop.song_id) ?? input.songs[0] ?? null
    : activeLesson
      ? songsById.get(activeLesson.song_id) ?? input.songs[0] ?? null
      : input.songs[0] ?? null;

  const repTargetType: "lesson" | "song" = activeLesson ? "lesson" : "song";
  const repTargetId = activeLesson?.id ?? activeSong?.id ?? "sample-d-dorian-study";
  const repAttempts = input.attempts.filter(
    (a) =>
      a.attempt.target_type === "lesson" || a.attempt.target_type === "song",
  );
  const repCue =
    repAttempts.length > 0 ? evaluateTempoProgressionCue(repAttempts) : null;
  const repAttemptDoneToday = attemptsToday.some(
    (a) =>
      a.attempt.target_type === "lesson" || a.attempt.target_type === "song",
  );
  const repCompleted = repAttemptDoneToday || manualSet.has("block-repertoire");

  const loopSpeedPct = activeLoop ? Math.round(activeLoop.speed * 100) : 75;
  const repTitle = activeLoop
    ? `Loop "${activeLoop.label}" at ${loopSpeedPct}%`
    : activeLesson
      ? `Practice "${activeLesson.title}"`
      : activeSong
        ? `Loop active section of "${activeSong.title}"`
        : "Loop D Dorian Legato & Singing Bend Study at 75%";

  const repDetail = repCue
    ? repCue.reason
    : activeLoop && activeSong
      ? `${activeSong.title} (${activeLoop.start_time.toFixed(1)}s–${activeLoop.end_time.toFixed(1)}s). Lock 3 clean passes before bumping speed.`
      : "Score a clean 4-bar section at 75% speed; bump tempo only after 3 clean passes (≥ 85%).";

  const repertoireBlock: DailyPlanBlock = {
    id: "block-repertoire",
    order: 2,
    kind: "repertoire",
    title: repTitle,
    subtitle: activeSong ? `Repertoire · ${activeSong.title}` : "Repertoire lesson loop",
    detail: repDetail,
    durationMinutes: 15,
    href:
      repCue?.action === "retry_80"
        ? `/songs?speed=${repCue.recommendedSpeedPercent}`
        : "/songs",
    ctaLabel:
      repCue?.action === "retry_80"
        ? `Retry at ${repCue.recommendedSpeedPercent}%`
        : "Open Songs & Lessons",
    completed: repCompleted,
    completionSource: repAttemptDoneToday
      ? "attempt"
      : manualSet.has("block-repertoire")
        ? "manual"
        : null,
    targetType: repTargetType,
    targetId: repTargetId,
    tempoCue: repCue,
    badgeText: repCue ? repCue.label : `${loopSpeedPct}% loop`,
  };

  // 3. Improv Block
  const activeProgression = input.progressions[0] ?? null;
  const activePhrase = input.phrases[0] ?? null;
  const improvAttempts = input.attempts.filter(
    (a) => a.attempt.target_type === "phrase",
  );
  const improvCue =
    improvAttempts.length > 0 ? evaluateTempoProgressionCue(improvAttempts) : null;
  const improvAttemptDoneToday = attemptsToday.some(
    (a) => a.attempt.target_type === "phrase",
  );
  const improvCompleted = improvAttemptDoneToday || manualSet.has("block-improv");

  const improvBlock: DailyPlanBlock = {
    id: "block-improv",
    order: 3,
    kind: "improv",
    title: activeProgression
      ? `Improvise over ${activeProgression.name} (${activeProgression.key})`
      : "Improvise over Dm9 to G13 vamp",
    subtitle: activePhrase
      ? `Style focus · ${activePhrase.style.replace(/_/g, " ")} (${activePhrase.position})`
      : "Chord-tone targeting & phrasing",
    detail:
      "Land on chord 3rds and 7ths on beat 1 using the fretboard heatmap and built-in backing groove.",
    durationMinutes: 15,
    href: "/improv",
    ctaLabel: "Open Improv Trainer",
    completed: improvCompleted,
    completionSource: improvAttemptDoneToday
      ? "attempt"
      : manualSet.has("block-improv")
        ? "manual"
        : null,
    targetType: "phrase",
    targetId: activePhrase?.id,
    tempoCue: improvCue,
    badgeText: activeProgression ? activeProgression.style.replace(/_/g, " ") : "Fusion / Funk",
  };

  // 4. Spaced-Repetition Review Queue
  const sortedQueue = sortReviewQueue(input.reviewItems, nowIso);
  const reviewEntries: DailyReviewQueueEntry[] = sortedQueue.map((entry) => {
    const key = `${entry.item.target_type}::${entry.item.target_id}`;
    const targetAttempts = attemptsByTarget.get(key) ?? [];
    const drill =
      entry.item.target_type === "drill"
        ? drillsById.get(entry.item.target_id) ?? null
        : null;
    const cue = evaluateTempoProgressionCue(targetAttempts);
    const completedToday = attemptsToday.some(
      (a) =>
        a.attempt.target_type === entry.item.target_type &&
        a.attempt.target_id === entry.item.target_id,
    );

    const recommendedSpeed =
      cue.action === "retry_80" ? cue.recommendedSpeedPercent : undefined;

    return {
      reviewItem: entry.item,
      label: resolveTargetLabel(
        entry.item.target_type,
        entry.item.target_id,
        lookups,
      ),
      status: entry.status,
      isDue: entry.isDue,
      overdueDays: entry.overdueDays,
      intervalLabel: formatReviewInterval(entry.item.interval),
      href: buildTargetHref(
        entry.item.target_type,
        entry.item.target_id,
        drill,
        recommendedSpeed,
      ),
      retry80Href: buildTargetHref(
        entry.item.target_type,
        entry.item.target_id,
        drill,
        80,
      ),
      completedToday,
      tempoCue: cue,
    };
  });

  const dueReviews = reviewEntries.filter((r) => r.isDue);
  const upcomingReviews = reviewEntries.filter((r) => !r.isDue).slice(0, 8);

  const dueRemainingCount = dueReviews.filter((r) => !r.completedToday).length;
  const reviewBlockCompleted =
    (dueReviews.length > 0 && dueRemainingCount === 0) ||
    manualSet.has("block-review");

  const blocks: DailyPlanBlock[] = [warmupBlock, repertoireBlock, improvBlock];

  if (dueReviews.length > 0) {
    const firstDue = dueReviews[0]!;
    blocks.push({
      id: "block-review",
      order: 4,
      kind: "review",
      title: `Spaced-repetition reviews (${dueReviews.length} due)`,
      subtitle:
        dueRemainingCount === 0
          ? "All due reviews cleared today"
          : `Next up: ${firstDue.label}`,
      detail:
        dueRemainingCount === 0
          ? "Every due review item has been re-scored and rescheduled."
          : `Resurfaced items with weak scores appear first. Clear ${dueRemainingCount} remaining due item${dueRemainingCount === 1 ? "" : "s"}.`,
      durationMinutes: Math.max(5, Math.min(20, dueReviews.length * 4)),
      href: firstDue.href,
      ctaLabel:
        firstDue.tempoCue.action === "retry_80"
          ? firstDue.tempoCue.label
          : "Practice next review",
      completed: reviewBlockCompleted,
      completionSource:
        dueRemainingCount === 0
          ? "attempt"
          : manualSet.has("block-review")
            ? "manual"
            : null,
      targetType: firstDue.reviewItem.target_type,
      targetId: firstDue.reviewItem.target_id,
      tempoCue: firstDue.tempoCue,
      badgeText: `${dueReviews.length} due`,
    });
  }

  // Apply AI Practice Coach recommendations directly to Today's blocks when active
  let coachAdjustment: DailyPlanCoachAdjustment | null = null;
  const activeCoach =
    input.coachReview && input.coachReview.appliedToTodayPlan
      ? input.coachReview
      : null;

  if (activeCoach && activeCoach.review.nextSessionPlan.length > 0) {
    const appliedBlockIds: string[] = [];
    for (const adj of activeCoach.review.nextSessionPlan) {
      const idx = blocks.findIndex((b) => b.kind === adj.blockKind);
      if (idx >= 0) {
        blocks[idx] = applyCoachAdjustmentToBlock(blocks[idx]!, adj);
        appliedBlockIds.push(blocks[idx]!.id);
      } else if (adj.blockKind === "review") {
        // No due review block yet — surface coach's targeted review/tempo-bump block
        const reviewBlock: DailyPlanBlock = applyCoachAdjustmentToBlock(
          {
            id: "block-review",
            order: blocks.length + 1,
            kind: "review",
            title: adj.title,
            subtitle: "Coach Plan · Target Focus",
            detail: adj.rationale,
            durationMinutes: adj.durationMinutes,
            href: "/drills",
            ctaLabel: "Open Coach Drill",
            completed: manualSet.has("block-review"),
            completionSource: manualSet.has("block-review") ? "manual" : null,
            targetType: adj.targetType,
            targetId: adj.targetId,
            tempoCue: null,
            badgeText: "Coach Plan",
          },
          adj,
        );
        blocks.push(reviewBlock);
        appliedBlockIds.push(reviewBlock.id);
      }
    }

    if (appliedBlockIds.length > 0) {
      coachAdjustment = {
        reviewId: activeCoach.id,
        sessionId: activeCoach.sessionId,
        generatedAt: activeCoach.generatedAt,
        provider: activeCoach.provider,
        model: activeCoach.model,
        headline: activeCoach.review.headline,
        appliedBlockIds,
        adjustments: activeCoach.review.nextSessionPlan,
      };
    }
  }

  const totalPlannedMinutes = blocks.reduce((acc, b) => acc + b.durationMinutes, 0);
  const completedBlockCount = blocks.filter((b) => b.completed).length;
  const totalBlockCount = blocks.length;
  const progressPercent =
    totalBlockCount > 0
      ? Math.round((completedBlockCount / totalBlockCount) * 100)
      : 0;

  const weakSpotSummary = coachAdjustment
    ? `AI Coach Plan active: ${coachAdjustment.headline}`
    : topWeakSpot
      ? `Today's warm-up targets ${topWeakSpot.label} (${topWeakSpot.score.toFixed(1)}/100) based on your latest scored takes.`
      : "No scored takes yet — start with the Bend Intonation calibration warm-up to establish your skill baseline.";

  // End-of-session summary
  const todaySession =
    [...input.sessions]
      .sort((a, b) => b.started_at.localeCompare(a.started_at))
      .find((s) => toUtcDateKey(s.started_at) === todayDate) ?? null;

  const todayBreakdown = analytics.consistency.dailyBreakdown.find(
    (d) => d.date === todayDate,
  );
  const totalMinutesToday = todayBreakdown?.minutes ?? 0;
  const cleanPassesToday = scoredToday.filter(
    (a) => (a.score?.overall ?? 0) >= 85,
  ).length;
  const avgScoreToday =
    scoredToday.length > 0
      ? Number(
          (
            scoredToday.reduce((acc, a) => acc + (a.score?.overall ?? 0), 0) /
            scoredToday.length
          ).toFixed(1),
        )
      : null;

  const keyWins: string[] = [];
  if (cleanPassesToday > 0) {
    keyWins.push(
      `Logged ${cleanPassesToday} clean pass${cleanPassesToday === 1 ? "" : "es"} (≥ 85%) today.`,
    );
  }
  const bumpedTargets = analytics.cleanTempoCeilings.filter(
    (c) => c.cue.action === "bump_tempo",
  );
  if (bumpedTargets.length > 0) {
    keyWins.push(
      `${bumpedTargets[0]!.label} hit 3 clean passes — ready to ${bumpedTargets[0]!.cue.label.toLowerCase()}.`,
    );
  }
  if (analytics.consistency.currentStreakDays > 0) {
    keyWins.push(
      `${analytics.consistency.currentStreakDays}-day active practice streak (${analytics.consistency.weeklyMinutes} min this week).`,
    );
  }
  if (completedBlockCount > 0) {
    keyWins.push(
      `Completed ${completedBlockCount} of ${totalBlockCount} planned session blocks.`,
    );
  }
  if (keyWins.length === 0) {
    keyWins.push(
      "Complete your first scored drill or lesson loop to unlock personalized wins and review intervals.",
    );
  }

  const reviewedTodayTargets = new Set(
    scoredToday.map((a) => `${a.attempt.target_type}::${a.attempt.target_id}`),
  );
  const updatedSchedule: UpdatedReviewScheduleRow[] = reviewEntries
    .slice(0, 8)
    .map((entry) => ({
      id: entry.reviewItem.id,
      targetType: entry.reviewItem.target_type,
      targetId: entry.reviewItem.target_id,
      label: entry.label,
      lastScore: entry.reviewItem.last_score,
      intervalLabel: entry.intervalLabel,
      dueAt: entry.reviewItem.due_at,
      ease: entry.reviewItem.ease,
      reviewedToday: reviewedTodayTargets.has(
        `${entry.reviewItem.target_type}::${entry.reviewItem.target_id}`,
      ),
    }));

  return {
    plan: {
      date: todayDate,
      totalPlannedMinutes,
      completedBlockCount,
      totalBlockCount,
      progressPercent,
      weakSpotSummary,
      blocks,
      dueReviews,
      upcomingReviews,
      coachAdjustment,
    },
    summary: {
      date: todayDate,
      sessionId: todaySession?.id ?? null,
      sessionClosed: Boolean(todaySession?.ended_at),
      totalMinutesToday,
      attemptsToday: attemptsToday.length,
      scoredAttemptsToday: scoredToday.length,
      cleanPassesToday,
      averageScoreToday: avgScoreToday,
      currentStreakDays: analytics.consistency.currentStreakDays,
      keyWins,
      updatedSchedule,
      notes: todaySession?.notes ?? null,
    },
  };
}
