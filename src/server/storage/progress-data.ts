import {
  PersistedCoachReviewSchema,
  buildDailyPracticePlan,
  computeProgressAnalytics,
  evaluateTempoProgressionCue,
  sortReviewQueue,
  toUtcDateKey,
  type AnalyticsAttemptRecord,
  type Attempt,
  type AttemptScore,
  type Drill,
  type NoteResult,
  type PersistedCoachReview,
  type PracticeSession,
  type ReviewItem,
  type TempoProgressionCue,
} from "@/core";
import type { GuitarHomeRepository } from "@/core";

export interface EnrichedAttemptView extends Attempt {
  score: AttemptScore | null;
  noteResults: NoteResult[];
  noteResultCount: number;
  drill: Drill | null;
  targetLabel: string;
  hasRecording: boolean;
  videoRecordingId: string | null;
  tempoCue: TempoProgressionCue;
}

const DRILL_TYPE_LABELS: Record<Drill["type"], string> = {
  bend: "Bend Intonation",
  vibrato: "Vibrato Control",
  legato: "Legato Evenness",
  timing: "Funk Timing & Groove",
  rhythm: "Funk Rhythm Guitar",
  chord_vocabulary: "Fusion Chord Vocabulary",
  call_response: "Call & Response",
  ear: "Ear Training",
};

export function loadStudioProgressSnapshot(
  repository: GuitarHomeRepository,
  nowIso: string = new Date().toISOString(),
) {
  const sessions = repository.practiceSessions.list();
  const drills = repository.drills.list();
  const songs = repository.songs.list();
  const lessons = repository.lessons.list();
  const loops = repository.loops.list();
  const progressions = repository.progressions.list();
  const phrases = repository.phrases.list();
  const reviewItems = repository.reviewItems.list();
  const skillSnapshots = repository.skillSnapshots.list();
  const allAttempts = repository.attempts.list();

  const drillsById = new Map(drills.map((d) => [d.id, d]));
  const songsById = new Map(songs.map((s) => [s.id, s]));
  const lessonsById = new Map(lessons.map((l) => [l.id, l]));
  const phrasesById = new Map(phrases.map((p) => [p.id, p]));
  const progressionsById = new Map(progressions.map((p) => [p.id, p]));

  const scoresByAttemptId = new Map(
    repository.attemptScores.list().map((s) => [s.attempt_id, s]),
  );
  const videoIdByAttemptId = new Map<string, string>();
  for (const vid of repository.videoRecordings.list()) {
    if (!videoIdByAttemptId.has(vid.attempt_id)) {
      videoIdByAttemptId.set(vid.attempt_id, vid.id);
    }
  }

  const resolveLabel = (
    targetType: Attempt["target_type"],
    targetId: string,
  ): string => {
    if (targetType === "drill") {
      const d = drillsById.get(targetId);
      if (d) {
        return `${DRILL_TYPE_LABELS[d.type]} · ${targetId.replace(/^drill-/, "")}`;
      }
      return `Drill · ${targetId}`;
    }
    if (targetType === "lesson") {
      const l = lessonsById.get(targetId);
      return l ? l.title : `Lesson · ${targetId}`;
    }
    if (targetType === "song") {
      const s = songsById.get(targetId);
      return s ? s.title : `Song · ${targetId}`;
    }
    const ph = phrasesById.get(targetId);
    if (ph) {
      const prog = progressionsById.get(ph.progression_id);
      return prog
        ? `${ph.style.replace(/_/g, " ")} · ${prog.name}`
        : `${ph.style.replace(/_/g, " ")} (${ph.position})`;
    }
    return `Phrase · ${targetId}`;
  };

  const analyticsRecords: AnalyticsAttemptRecord[] = allAttempts.map(
    (attempt) => {
      const score = scoresByAttemptId.get(attempt.id) ?? null;
      const noteResults = repository.noteResults.listByAttempt(attempt.id);
      const drill =
        attempt.target_type === "drill"
          ? drillsById.get(attempt.target_id) ?? null
          : null;
      return {
        attempt,
        score,
        noteResults,
        drill,
        targetLabel: resolveLabel(attempt.target_type, attempt.target_id),
      };
    },
  );

  // Pre-compute tempo progression cues per target
  const recordsByTarget = new Map<string, AnalyticsAttemptRecord[]>();
  for (const rec of analyticsRecords) {
    const key = `${rec.attempt.target_type}::${rec.attempt.target_id}`;
    const list = recordsByTarget.get(key) ?? [];
    list.push(rec);
    recordsByTarget.set(key, list);
  }
  const cuesByTarget = new Map<string, TempoProgressionCue>();
  for (const [key, list] of recordsByTarget.entries()) {
    cuesByTarget.set(key, evaluateTempoProgressionCue(list));
  }

  const enrichedAttempts: EnrichedAttemptView[] = analyticsRecords.map(
    (rec) => {
      const key = `${rec.attempt.target_type}::${rec.attempt.target_id}`;
      return {
        ...rec.attempt,
        score: rec.score,
        noteResults: [...(rec.noteResults ?? [])],
        noteResultCount: rec.noteResults?.length ?? 0,
        drill: rec.drill ?? null,
        targetLabel: rec.targetLabel ?? rec.attempt.target_id,
        hasRecording: Boolean(rec.attempt.recording_path),
        videoRecordingId: videoIdByAttemptId.get(rec.attempt.id) ?? null,
        tempoCue: cuesByTarget.get(key) ?? evaluateTempoProgressionCue([rec]),
      };
    },
  );

  const analytics = computeProgressAnalytics({
    sessions,
    attempts: analyticsRecords,
    skillSnapshots,
    nowIso,
  });

  const latestBySkill: Record<
    string,
    { value: number; date: string; count: number }
  > = {};
  for (const snap of skillSnapshots) {
    const existing = latestBySkill[snap.skill];
    if (!existing) {
      latestBySkill[snap.skill] = {
        value: snap.value,
        date: snap.date,
        count: 1,
      };
    } else {
      existing.count += 1;
    }
  }

  const todayDate = toUtcDateKey(nowIso);
  const todaySession: PracticeSession | null =
    sessions.find((s) => toUtcDateKey(s.started_at) === todayDate) ?? null;

  const manualCompletedBlockIds = Array.isArray(
    todaySession?.plan_json?.completedBlockIds,
  )
    ? (todaySession.plan_json.completedBlockIds as unknown[]).filter(
        (v): v is string => typeof v === "string",
      )
    : [];

  // Collect persisted AI Practice Coach reviews from PracticeSession.plan_json
  const coachReviews: PersistedCoachReview[] = [];
  for (const session of sessions) {
    const rawCoach = session.plan_json?.coachReview;
    if (!rawCoach) continue;
    const parsedCoach = PersistedCoachReviewSchema.safeParse(rawCoach);
    if (parsedCoach.success) {
      coachReviews.push(parsedCoach.data);
    }
  }
  coachReviews.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));

  const latestCoachReview = coachReviews[0] ?? null;
  const activeAppliedCoachReview =
    coachReviews.find((r) => r.appliedToTodayPlan) ?? null;

  const daily = buildDailyPracticePlan({
    sessions,
    attempts: analyticsRecords,
    skillSnapshots,
    reviewItems,
    drills,
    songs,
    lessons,
    loops,
    progressions,
    phrases,
    manualCompletedBlockIds,
    coachReview: activeAppliedCoachReview,
    nowIso,
  });

  const reviewQueue = sortReviewQueue(reviewItems, nowIso).map((entry) => ({
    ...entry,
    label: resolveLabel(entry.item.target_type, entry.item.target_id),
  }));

  return {
    sessions,
    drills,
    songs,
    lessons,
    loops,
    progressions,
    phrases,
    reviewItems,
    reviewQueue,
    skillSnapshots,
    latestBySkill,
    enrichedAttempts,
    analyticsRecords,
    analytics,
    todaySession,
    daily,
    latestCoachReview,
    coachReviews,
  };
}

export function upsertReviewItemForScore(
  repository: GuitarHomeRepository,
  params: {
    targetType: ReviewItem["target_type"];
    targetId: string;
    overallScore: number;
    reviewedAtIso: string;
    scheduleFn: (
      existing: ReviewItem | null,
      score: number,
      opts: {
        targetType: ReviewItem["target_type"];
        targetId: string;
        reviewedAtIso: string;
      },
    ) => { item: ReviewItem };
  },
): ReviewItem {
  const existing = repository.reviewItems.getByTarget(
    params.targetType,
    params.targetId,
  );
  const scheduled = params.scheduleFn(existing, params.overallScore, {
    targetType: params.targetType,
    targetId: params.targetId,
    reviewedAtIso: params.reviewedAtIso,
  });
  return existing
    ? repository.reviewItems.update(scheduled.item)
    : repository.reviewItems.create(scheduled.item);
}
