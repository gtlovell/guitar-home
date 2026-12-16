import { describe, expect, it } from "vitest";
import {
  DEFAULT_REVIEW_EASE,
  GuitarHomeRepository,
  MIN_REVIEW_EASE,
  buildDailyPracticePlan,
  computeCleanTempoCeilings,
  computeMultiWeekTrends,
  computePracticeConsistency,
  computeProgressAnalytics,
  computeSkillBalanceRadar,
  evaluateReviewUrgency,
  evaluateTempoProgressionCue,
  runMigrations,
  scheduleReviewItem,
  sortReviewQueue,
  type AnalyticsAttemptRecord,
  type Attempt,
  type AttemptScore,
  type Drill,
  type PracticeSession,
  type ReviewItem,
  type SkillSnapshot,
} from "@/core";
import { createSqliteAdapter } from "@/server/storage/sqlite-adapter";

function makeAttemptRecord(overrides: {
  id: string;
  sessionId?: string;
  targetType?: Attempt["target_type"];
  targetId?: string;
  tempo?: number;
  speed?: number;
  createdAt: string;
  overall: number;
  pitchAccuracy?: number | null;
  bendAccuracy?: number | null;
  vibratoScore?: number | null;
  timingOffsetMs?: number | null;
  timingSdMs?: number | null;
  legatoEvenness?: number | null;
  chordToneTargeting?: number | null;
  drill?: Drill | null;
  noteCentsErrors?: number[];
}): AnalyticsAttemptRecord {
  const attempt: Attempt = {
    id: overrides.id,
    session_id: overrides.sessionId ?? "sess-1",
    target_type: overrides.targetType ?? "drill",
    target_id: overrides.targetId ?? "drill-bend-s3-f12-2st",
    tempo: overrides.tempo ?? 100,
    speed: overrides.speed ?? 1.0,
    recording_path: null,
    created_at: overrides.createdAt,
  };
  const score: AttemptScore = {
    attempt_id: attempt.id,
    pitch_accuracy: overrides.pitchAccuracy ?? null,
    bend_accuracy: overrides.bendAccuracy ?? null,
    vibrato_score: overrides.vibratoScore ?? null,
    timing_offset_ms: overrides.timingOffsetMs ?? null,
    timing_sd_ms: overrides.timingSdMs ?? null,
    legato_evenness: overrides.legatoEvenness ?? null,
    chord_tone_targeting: overrides.chordToneTargeting ?? null,
    overall: overrides.overall,
  };
  const noteResults = (overrides.noteCentsErrors ?? []).map((ce, i) => ({
    id: `${attempt.id}-nr-${i + 1}`,
    attempt_id: attempt.id,
    expected_note_id: `exp-${i + 1}`,
    detected_pitch: 67 + ce / 100,
    cents_error: ce,
    onset_offset_ms: 2,
    detected: true,
    confidence: 0.92,
  }));

  return {
    attempt,
    score,
    noteResults,
    drill: overrides.drill ?? null,
  };
}

describe("Milestone 8: Progress Analytics Selectors (LOV-275)", () => {
  it("computes weekly practice minutes, prior-week delta, current streak, and longest streak", () => {
    const nowIso = "2026-12-16T18:00:00.000Z";
    const sessions: PracticeSession[] = [
      // Prior week: 3-day streak (Dec 2, 3, 4) -> 30 min total
      {
        id: "s-prev-1",
        started_at: "2026-12-02T10:00:00.000Z",
        ended_at: "2026-12-02T10:15:00.000Z",
        plan_json: {},
        notes: null,
      },
      {
        id: "s-prev-2",
        started_at: "2026-12-03T10:00:00.000Z",
        ended_at: "2026-12-03T10:10:00.000Z",
        plan_json: {},
        notes: null,
      },
      {
        id: "s-prev-3",
        started_at: "2026-12-04T10:00:00.000Z",
        ended_at: "2026-12-04T10:20:00.000Z",
        plan_json: {},
        notes: null,
      },
      // Previous 7-day window (Dec 3..Dec 9): Dec 8 -> 20 min
      {
        id: "s-prior-wk",
        started_at: "2026-12-08T10:00:00.000Z",
        ended_at: "2026-12-08T10:20:00.000Z",
        plan_json: {},
        notes: null,
      },
      // Current 7-day window (Dec 10..Dec 16): Dec 15 & Dec 16 -> 2-day active streak, 45 min
      {
        id: "s-yest",
        started_at: "2026-12-15T14:00:00.000Z",
        ended_at: "2026-12-15T14:25:00.000Z",
        plan_json: {},
        notes: null,
      },
      {
        id: "s-today",
        started_at: "2026-12-16T14:00:00.000Z",
        ended_at: "2026-12-16T14:20:00.000Z",
        plan_json: {},
        notes: null,
      },
    ];

    const metrics = computePracticeConsistency(sessions, [], nowIso);
    expect(metrics.weeklyMinutes).toBe(45);
    expect(metrics.previousWeekMinutes).toBe(50); // Dec 3 (10) + Dec 4 (20) + Dec 8 (20)
    expect(metrics.weeklyMinutesDelta).toBe(-5);
    expect(metrics.currentStreakDays).toBe(2);
    expect(metrics.longestStreakDays).toBe(3);
    expect(metrics.practicedToday).toBe(true);
    expect(metrics.activeDaysLast7).toBe(2);
    expect(metrics.dailyBreakdown).toHaveLength(14);
  });

  it("computes 3-clean-pass clean tempo ceilings and enforces bump vs retry-at-80% cues", () => {
    const drill: Drill = {
      id: "drill-legato-dorian",
      type: "legato",
      settings_json: { bpm: 110 },
    };

    // Only 2 clean passes at 100 BPM -> no ceiling unlocked yet
    const twoClean = [
      makeAttemptRecord({
        id: "a1",
        targetId: drill.id,
        drill,
        tempo: 100,
        speed: 1.0,
        overall: 90,
        createdAt: "2026-12-16T10:00:00.000Z",
      }),
      makeAttemptRecord({
        id: "a2",
        targetId: drill.id,
        drill,
        tempo: 100,
        speed: 1.0,
        overall: 88,
        createdAt: "2026-12-16T10:05:00.000Z",
      }),
    ];
    const building = computeCleanTempoCeilings(twoClean);
    expect(building[0]?.ceilingBpm).toBeNull();
    expect(building[0]?.bestSinglePassBpm).toBe(100);
    expect(building[0]?.cue.action).toBe("hold_tempo");

    // 3rd clean pass at 110 BPM unlocks monotonic 3-clean-pass ceiling at 100 BPM (3 passes >= 100 BPM)
    const threeClean = [
      ...twoClean,
      makeAttemptRecord({
        id: "a3",
        targetId: drill.id,
        drill,
        tempo: 110,
        speed: 1.0,
        overall: 91,
        createdAt: "2026-12-16T10:10:00.000Z",
      }),
    ];
    const unlocked = computeCleanTempoCeilings(threeClean);
    expect(unlocked[0]?.ceilingBpm).toBe(100);

    // 3 consecutive clean passes at 110 BPM raises ceiling to 110 BPM and triggers bump_tempo
    const fiveClean = [
      ...threeClean,
      makeAttemptRecord({
        id: "a4",
        targetId: drill.id,
        drill,
        tempo: 110,
        speed: 1.0,
        overall: 92,
        createdAt: "2026-12-16T10:15:00.000Z",
      }),
      makeAttemptRecord({
        id: "a5",
        targetId: drill.id,
        drill,
        tempo: 110,
        speed: 1.0,
        overall: 94,
        createdAt: "2026-12-16T10:20:00.000Z",
      }),
    ];
    const bumped = computeCleanTempoCeilings(fiveClean);
    expect(bumped[0]?.ceilingBpm).toBe(110);
    expect(bumped[0]?.cue.action).toBe("bump_tempo");
    expect(bumped[0]?.cue.recommendedTempo).toBe(115);

    // Error cluster triggers "Retry at 80%"
    const clusteredErrors = [
      makeAttemptRecord({
        id: "e1",
        targetId: drill.id,
        drill,
        tempo: 120,
        speed: 1.0,
        overall: 62,
        createdAt: "2026-12-16T11:00:00.000Z",
      }),
    ];
    const retryCue = evaluateTempoProgressionCue(clusteredErrors);
    expect(retryCue.action).toBe("retry_80");
    expect(retryCue.recommendedSpeedPercent).toBe(80);
    expect(retryCue.label).toContain("80%");
  });

  it("plots multi-week trends for bend cents error, vibrato, timing offset/SD, and legato alongside Skill Balance radar", () => {
    const nowIso = "2026-12-16T18:00:00.000Z";
    const bendDrill: Drill = { id: "drill-bend", type: "bend", settings_json: {} };

    const attempts: AnalyticsAttemptRecord[] = [
      makeAttemptRecord({
        id: "wk1-bend",
        targetId: "drill-bend",
        drill: bendDrill,
        createdAt: "2026-12-01T12:00:00.000Z",
        overall: 74,
        bendAccuracy: 74,
        noteCentsErrors: [-18, 16],
      }),
      makeAttemptRecord({
        id: "wk2-timing",
        targetId: "drill-timing",
        createdAt: "2026-12-09T12:00:00.000Z",
        overall: 86,
        timingOffsetMs: -8.5,
        timingSdMs: 11.2,
        vibratoScore: 84,
        legatoEvenness: 81,
      }),
      makeAttemptRecord({
        id: "wk3-bend",
        targetId: "drill-bend",
        drill: bendDrill,
        createdAt: "2026-12-16T12:00:00.000Z",
        overall: 94,
        bendAccuracy: 95,
        noteCentsErrors: [-4, 6],
        vibratoScore: 91,
        legatoEvenness: 89,
      }),
    ];

    const { weeklyTrends, recentAttemptTrends } = computeMultiWeekTrends(attempts, {
      nowIso,
      weeks: 4,
    });
    expect(weeklyTrends).toHaveLength(4);
    expect(recentAttemptTrends).toHaveLength(3);
    // Week 1 bend cents error should be mean(|-18|, |16|) = 17c; Week 3 should improve to 5c
    const populatedBendWeeks = weeklyTrends.filter((w) => w.bendCentsError !== null);
    expect(populatedBendWeeks[0]?.bendCentsError).toBe(17);
    expect(populatedBendWeeks[populatedBendWeeks.length - 1]?.bendCentsError).toBe(5);

    const snapshots: SkillSnapshot[] = [
      { id: "s1", date: "2026-12-01", skill: "pitch_accuracy", value: 88 },
      { id: "s2", date: "2026-12-01", skill: "bend_accuracy", value: 70 },
      { id: "s3", date: "2026-12-16", skill: "bend_accuracy", value: 94 },
      { id: "s4", date: "2026-12-16", skill: "vibrato_score", value: 91 },
      { id: "s5", date: "2026-12-16", skill: "timing_offset_ms", value: -6.0 },
      { id: "s6", date: "2026-12-16", skill: "timing_sd_ms", value: 9.5 },
      { id: "s7", date: "2026-12-16", skill: "legato_evenness", value: 68 },
      { id: "s8", date: "2026-12-16", skill: "chord_tone_targeting", value: 82 },
    ];

    const radar = computeSkillBalanceRadar(attempts, snapshots);
    expect(radar).toHaveLength(6);
    const bendsAxis = radar.find((r) => r.axis === "bends");
    const timingAxis = radar.find((r) => r.axis === "timing");
    expect(bendsAxis?.hasData).toBe(true);
    expect(bendsAxis?.delta).toBe(24);
    expect(timingAxis?.rawDisplay).toContain("-6.0 ms");
    expect(timingAxis?.rawDisplay).toContain("SD 9.5 ms");

    const full = computeProgressAnalytics({
      sessions: [],
      attempts,
      skillSnapshots: snapshots,
      nowIso,
    });
    // Legato (68) should surface as the top weak spot
    expect(full.weakSpots[0]?.axis).toBe("legato");
    expect(full.weakSpots[0]?.drillType).toBe("legato");
  });
});

describe("Milestone 8: Spaced Repetition Scheduler & Today Daily Plan (LOV-276)", () => {
  it("schedules ReviewItem deterministically across low, passing, and mastery scores", () => {
    const t0 = "2026-12-10T10:00:00.000Z";

    // 1. Low score (< 50): short 12h resurface and reduced ease
    const hard = scheduleReviewItem(null, 42, {
      targetType: "drill",
      targetId: "drill-bend-s3-f12-2st",
      reviewedAtIso: t0,
    });
    expect(hard.band).toBe("struggle");
    expect(hard.item.interval).toBe(0.5);
    expect(hard.item.ease).toBeLessThan(DEFAULT_REVIEW_EASE);
    expect(hard.item.due_at).toBe("2026-12-10T22:00:00.000Z");
    expect(hard.item.last_score).toBe(42);

    // 2. Weak score (50..69.9): 1-day interval
    const weak = scheduleReviewItem(hard.item, 64, {
      reviewedAtIso: "2026-12-11T10:00:00.000Z",
    });
    expect(weak.band).toBe("struggle");
    expect(weak.item.interval).toBe(1);
    expect(weak.item.due_at).toBe("2026-12-12T10:00:00.000Z");

    // 3. Passing score (70..87.9): modest interval growth
    const passing = scheduleReviewItem(weak.item, 83, {
      reviewedAtIso: "2026-12-12T10:00:00.000Z",
    });
    expect(passing.band).toBe("passing");
    expect(passing.item.interval).toBeGreaterThan(weak.item.interval);
    expect(passing.item.ease).toBeGreaterThanOrEqual(weak.item.ease);

    // 4. Mastery score (>= 88): spaces out significantly and boosts ease
    const mastery1 = scheduleReviewItem(passing.item, 96, {
      reviewedAtIso: "2026-12-14T10:00:00.000Z",
    });
    expect(mastery1.band).toBe("mastery");
    expect(mastery1.item.interval).toBeGreaterThanOrEqual(6);
    expect(mastery1.item.ease).toBeGreaterThan(passing.item.ease);

    const mastery2 = scheduleReviewItem(mastery1.item, 97, {
      reviewedAtIso: "2026-12-20T10:00:00.000Z",
    });
    expect(mastery2.item.interval).toBeGreaterThan(mastery1.item.interval);

    // 5. Repeated lapses never drop ease below MIN_REVIEW_EASE
    let struggling: ReviewItem = mastery2.item;
    for (let i = 0; i < 10; i += 1) {
      struggling = scheduleReviewItem(struggling, 30, {
        reviewedAtIso: "2026-12-21T10:00:00.000Z",
      }).item;
    }
    expect(struggling.ease).toBeGreaterThanOrEqual(MIN_REVIEW_EASE);
    expect(struggling.interval).toBe(0.5);
  });

  it("prioritizes overdue weak items ahead of upcoming items in the review queue", () => {
    const nowIso = "2026-12-16T15:00:00.000Z";
    const items: ReviewItem[] = [
      {
        id: "r-upcoming",
        target_type: "phrase",
        target_id: "phrase-1",
        due_at: "2026-12-20T15:00:00.000Z",
        interval: 6,
        ease: 2.6,
        last_score: 94,
      },
      {
        id: "r-overdue-weak",
        target_type: "drill",
        target_id: "drill-bend",
        due_at: "2026-12-14T15:00:00.000Z",
        interval: 1,
        ease: 2.1,
        last_score: 58,
      },
      {
        id: "r-due-today",
        target_type: "lesson",
        target_id: "lesson-1",
        due_at: "2026-12-16T10:00:00.000Z",
        interval: 2,
        ease: 2.4,
        last_score: 79,
      },
    ];

    const queue = sortReviewQueue(items, nowIso);
    expect(queue[0]?.item.id).toBe("r-overdue-weak");
    expect(queue[0]?.status).toBe("overdue");
    expect(queue[1]?.item.id).toBe("r-due-today");
    expect(queue[1]?.status).toBe("due_today");
    expect(queue[2]?.item.id).toBe("r-upcoming");
    expect(queue[2]?.isDue).toBe(false);

    const urgency = evaluateReviewUrgency(items[1]!, nowIso);
    expect(urgency.overdueDays).toBe(2);
  });

  it("generates Today's Daily Plan targeting recent weak spots and refreshes checklist after scored attempts", async () => {
    const nowIso = "2026-12-16T15:00:00.000Z";
    const adapter = await createSqliteAdapter();
    runMigrations(adapter);
    const repo = new GuitarHomeRepository(adapter);

    const drill: Drill = repo.drills.create({
      id: "drill-vibrato-s2-f10",
      type: "vibrato",
      settings_json: { string: 2, fret: 10 },
    });

    const reviewDue = repo.reviewItems.create({
      id: "review-drill-vibrato-s2-f10",
      target_type: "drill",
      target_id: drill.id,
      due_at: "2026-12-15T12:00:00.000Z",
      interval: 1,
      ease: 2.2,
      last_score: 64,
    });

    const yesterdaySession = repo.practiceSessions.create({
      id: "sess-yest",
      started_at: "2026-12-15T12:00:00.000Z",
      ended_at: "2026-12-15T12:20:00.000Z",
      plan_json: {},
      notes: null,
    });

    const weakVibratoAttempt = makeAttemptRecord({
      id: "att-yest-vib",
      sessionId: yesterdaySession.id,
      targetType: "drill",
      targetId: drill.id,
      drill,
      tempo: 100,
      speed: 1.0,
      overall: 64,
      vibratoScore: 64,
      createdAt: "2026-12-15T12:10:00.000Z",
    });

    const before = buildDailyPracticePlan({
      sessions: [yesterdaySession],
      attempts: [weakVibratoAttempt],
      skillSnapshots: [
        { id: "sn-1", date: "2026-12-15", skill: "vibrato_score", value: 64 },
        { id: "sn-2", date: "2026-12-15", skill: "bend_accuracy", value: 92 },
      ],
      reviewItems: [reviewDue],
      drills: [drill],
      songs: [],
      lessons: [],
      loops: [],
      progressions: [],
      phrases: [],
      nowIso,
    });

    // Warm-up targets Vibrato (the weak spot!) and offers Retry at 80% cue
    expect(before.plan.blocks[0]?.kind).toBe("warmup");
    expect(before.plan.blocks[0]?.title).toContain("Vibrato");
    expect(before.plan.blocks[0]?.tempoCue?.action).toBe("retry_80");
    expect(before.plan.blocks[0]?.completed).toBe(false);
    expect(before.plan.dueReviews).toHaveLength(1);
    expect(before.plan.blocks).toHaveLength(4); // Warmup + Repertoire + Improv + Review

    // Now complete a clean scored vibrato attempt today -> updates ReviewItem and marks warmup + review complete
    const todayAttempt = makeAttemptRecord({
      id: "att-today-vib",
      sessionId: "sess-today",
      targetType: "drill",
      targetId: drill.id,
      drill,
      tempo: 100,
      speed: 0.8,
      overall: 93,
      vibratoScore: 93,
      createdAt: nowIso,
    });
    const rescheduled = scheduleReviewItem(reviewDue, 93, {
      reviewedAtIso: nowIso,
    });
    repo.reviewItems.update(rescheduled.item);
    expect(repo.reviewItems.getByTarget("drill", drill.id)?.interval).toBeGreaterThan(
      reviewDue.interval,
    );

    const after = buildDailyPracticePlan({
      sessions: [
        yesterdaySession,
        {
          id: "sess-today",
          started_at: "2026-12-16T14:40:00.000Z",
          ended_at: null,
          plan_json: {},
          notes: null,
        },
      ],
      attempts: [weakVibratoAttempt, todayAttempt],
      skillSnapshots: [
        { id: "sn-1", date: "2026-12-15", skill: "vibrato_score", value: 64 },
        { id: "sn-2", date: "2026-12-15", skill: "bend_accuracy", value: 92 },
        { id: "sn-3", date: "2026-12-16", skill: "vibrato_score", value: 93 },
      ],
      reviewItems: [rescheduled.item],
      drills: [drill],
      songs: [],
      lessons: [],
      loops: [],
      progressions: [],
      phrases: [],
      nowIso,
    });

    expect(after.plan.blocks[0]?.completed).toBe(true);
    expect(after.plan.blocks[0]?.completionSource).toBe("attempt");
    expect(after.plan.dueReviews).toHaveLength(0);
    expect(after.plan.upcomingReviews).toHaveLength(1);
    expect(after.summary.scoredAttemptsToday).toBe(1);
    expect(after.summary.cleanPassesToday).toBe(1);
    expect(after.summary.currentStreakDays).toBe(2);

    adapter.close();
  });
});
