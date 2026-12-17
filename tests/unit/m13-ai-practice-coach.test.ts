import { describe, expect, it } from "vitest";
import {
  ApprovedAIProviderSchema,
  CoachCitationValidationError,
  GuitarHomeRepository,
  buildCoachSessionTelemetry,
  buildDailyPracticePlan,
  estimateCoachCost,
  runMigrations,
  synthesizeDeterministicCoachOutput,
  validateAndSanitizeCoachOutput,
  type AICoachRawOutput,
  type AnalyticsAttemptRecord,
  type PracticeSession,
  type SkillSnapshot,
} from "@/core";
import {
  generateSessionCoachReview,
  setCoachReviewAppliedState,
  type AIProvider,
  type AIStructuredRequest,
  type AIStructuredResponse,
} from "@/server/ai";
import { loadStudioProgressSnapshot } from "@/server/storage/progress-data";
import { createSqliteAdapter } from "@/server/storage/sqlite-adapter";

function createSampleTelemetryFixture() {
  const priorSession: PracticeSession = {
    id: "sess-prior",
    started_at: "2026-12-14T18:00:00.000Z",
    ended_at: "2026-12-14T18:30:00.000Z",
    plan_json: { source: "m8-today-plan", loggedMinutes: 30 },
    notes: "Baseline session",
  };

  const currentSession: PracticeSession = {
    id: "sess-current",
    started_at: "2026-12-16T18:00:00.000Z",
    ended_at: "2026-12-16T18:35:00.000Z",
    plan_json: { source: "m8-today-plan", loggedMinutes: 35 },
    notes: "Worked on whole-step bends and D Dorian legato",
  };

  const attempts: AnalyticsAttemptRecord[] = [
    // Prior session legato take (78/100)
    {
      attempt: {
        id: "att-prior-legato",
        session_id: priorSession.id,
        target_type: "drill",
        target_id: "drill-legato-dorian",
        tempo: 104,
        speed: 1.0,
        recording_path: null,
        created_at: "2026-12-14T18:15:00.000Z",
      },
      drill: {
        id: "drill-legato-dorian",
        type: "legato",
        settings_json: { bpm: 104 },
      },
      score: {
        attempt_id: "att-prior-legato",
        pitch_accuracy: 85,
        bend_accuracy: null,
        vibrato_score: null,
        timing_offset_ms: 8.0,
        timing_sd_ms: 14.5,
        legato_evenness: 78,
        chord_tone_targeting: null,
        overall: 78,
      },
      noteResults: [],
      targetLabel: "Legato Evenness · dorian",
    },
    // Current session: 3 clean legato passes at 112 BPM -> unlocks 112 BPM ceiling & bump to 117 BPM
    ...[0, 1, 2].map(
      (idx): AnalyticsAttemptRecord => ({
        attempt: {
          id: `att-curr-legato-${idx + 1}`,
          session_id: currentSession.id,
          target_type: "drill",
          target_id: "drill-legato-dorian",
          tempo: 112,
          speed: 1.0,
          recording_path: null,
          created_at: `2026-12-16T18:0${idx + 2}:00.000Z`,
        },
        drill: {
          id: "drill-legato-dorian",
          type: "legato",
          settings_json: { bpm: 112 },
        },
        score: {
          attempt_id: `att-curr-legato-${idx + 1}`,
          pitch_accuracy: 94,
          bend_accuracy: null,
          vibrato_score: null,
          timing_offset_ms: -2.0,
          timing_sd_ms: 8.0,
          legato_evenness: 92,
          chord_tone_targeting: null,
          overall: 92,
        },
        noteResults: [
          {
            id: `nr-leg-${idx}-1`,
            attempt_id: `att-curr-legato-${idx + 1}`,
            expected_note_id: "n-1",
            detected_pitch: 62.02,
            cents_error: 2.0,
            onset_offset_ms: -2.0,
            detected: true,
            confidence: 0.96,
          },
        ],
        targetLabel: "Legato Evenness · dorian",
      }),
    ),
    // Current session: bend drill where bends average exactly -18.0 cents (18 cents flat)
    {
      attempt: {
        id: "att-curr-bend-1",
        session_id: currentSession.id,
        target_type: "drill",
        target_id: "drill-bend-whole",
        tempo: 100,
        speed: 1.0,
        recording_path: null,
        created_at: "2026-12-16T18:20:00.000Z",
      },
      drill: {
        id: "drill-bend-whole",
        type: "bend",
        settings_json: { targetSemitones: 2 },
      },
      score: {
        attempt_id: "att-curr-bend-1",
        pitch_accuracy: 74,
        bend_accuracy: 64,
        vibrato_score: null,
        timing_offset_ms: 14.0,
        timing_sd_ms: 18.5,
        legato_evenness: null,
        chord_tone_targeting: null,
        overall: 64,
      },
      noteResults: [
        {
          id: "nr-bend-1",
          attempt_id: "att-curr-bend-1",
          expected_note_id: "b-1",
          detected_pitch: 68.8,
          cents_error: -20.0,
          onset_offset_ms: 13.0,
          detected: true,
          confidence: 0.95,
        },
        {
          id: "nr-bend-2",
          attempt_id: "att-curr-bend-1",
          expected_note_id: "b-2",
          detected_pitch: 68.84,
          cents_error: -16.0,
          onset_offset_ms: 15.0,
          detected: true,
          confidence: 0.94,
        },
        {
          id: "nr-bend-3",
          attempt_id: "att-curr-bend-1",
          expected_note_id: "b-3",
          detected_pitch: 68.82,
          cents_error: -18.0,
          onset_offset_ms: 14.0,
          detected: true,
          confidence: 0.96,
        },
      ],
      targetLabel: "Bend Intonation · whole",
    },
  ];

  const skillSnapshots: SkillSnapshot[] = [
    { id: "snap-1", date: "2026-12-14", skill: "legato_evenness", value: 78 },
    { id: "snap-2", date: "2026-12-16", skill: "legato_evenness", value: 92 },
    { id: "snap-3", date: "2026-12-16", skill: "bend_accuracy", value: 64 },
  ];

  return {
    sessions: [priorSession, currentSession],
    attempts,
    skillSnapshots,
    currentSessionId: currentSession.id,
  };
}

describe("Milestone 13: Measured AI Practice Coach (LOV-290)", () => {
  it("builds verified session telemetry strictly from stored AttemptScore, NoteResult, SkillSnapshot & CleanTempoCeiling data", () => {
    const fixture = createSampleTelemetryFixture();
    const telemetry = buildCoachSessionTelemetry({
      sessions: fixture.sessions,
      attempts: fixture.attempts,
      skillSnapshots: fixture.skillSnapshots,
      sessionId: fixture.currentSessionId,
      nowIso: "2026-12-16T19:00:00.000Z",
    });

    expect(telemetry.hasMeasuredData).toBe(true);
    expect(telemetry.sessionId).toBe(fixture.currentSessionId);
    expect(telemetry.sessionOverview.scoredAttemptCount).toBe(4);
    expect(telemetry.sessionOverview.cleanPassCount).toBe(3);
    expect(telemetry.noteAggregates.meanSignedBendCents).toBe(-18);
    expect(telemetry.noteAggregates.meanAbsBendCents).toBe(18);

    const byId = new Map(telemetry.metricsCatalog.map((m) => [m.metricId, m]));
    expect(byId.get("bends.mean_signed_cents")?.value).toBe(-18);
    expect(byId.get("bends.mean_signed_cents")?.directionHint).toBe("flat");
    expect(byId.get("bends.mean_signed_cents")?.source).toBe("note_result");
    expect(byId.get("legato.evenness")?.value).toBe(92);
    expect(byId.get("legato.evenness_delta")?.value).toBe(14);
    expect(byId.get("ceiling.drill-legato-dorian.bpm")?.value).toBe(112);
    expect(byId.get("ceiling.drill-legato-dorian.recommended_tempo")?.value).toBe(117);
  });

  it("deterministic telemetry-grounded coach synthesizer passes strict citation validation with zero unbacked claims", () => {
    const fixture = createSampleTelemetryFixture();
    const telemetry = buildCoachSessionTelemetry({
      sessions: fixture.sessions,
      attempts: fixture.attempts,
      skillSnapshots: fixture.skillSnapshots,
      sessionId: fixture.currentSessionId,
      nowIso: "2026-12-16T19:00:00.000Z",
    });

    const deterministic = synthesizeDeterministicCoachOutput(telemetry);
    const result = validateAndSanitizeCoachOutput(deterministic, telemetry, {
      mode: "reject",
    });

    expect(result.validation.valid).toBe(true);
    expect(result.validation.rejectedClaims).toHaveLength(0);
    expect(result.validation.verifiedCitationCount).toBeGreaterThanOrEqual(3);
    expect(result.review.bottlenecks.length).toBeGreaterThanOrEqual(1);
    expect(result.review.bottlenecks.length).toBeLessThanOrEqual(2);
    expect(result.review.bottlenecks[0]?.skill).toBe("bends");
    expect(result.review.bottlenecks[0]?.title).toContain("18.0 cents flat");
    expect(result.review.nextSessionPlan.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects or strips any metric claim not backed by the session's measured telemetry payload (LOV-290 agent note)", () => {
    const fixture = createSampleTelemetryFixture();
    const telemetry = buildCoachSessionTelemetry({
      sessions: fixture.sessions,
      attempts: fixture.attempts,
      skillSnapshots: fixture.skillSnapshots,
      sessionId: fixture.currentSessionId,
      nowIso: "2026-12-16T19:00:00.000Z",
    });

    const hallucinatedOutput: AICoachRawOutput = {
      headline: "Bends were 18 cents flat while legato hit 112 BPM",
      summary:
        "Bends averaged 18 cents flat during today's session. Vibrato speed spiked to 7.4 Hz on chorus sustain. Legato evenness reached 92/100.",
      improvements: [
        // Valid backed improvement
        {
          title: "Legato evenness improved to 92/100",
          detail: "Legato evenness climbed to 92/100 (+14 pts vs prior sessions).",
          citations: [
            {
              metricId: "legato.evenness",
              claimedValue: 92,
              quote: "legato evenness 92/100",
            },
            {
              metricId: "legato.evenness_delta",
              claimedValue: 14,
              quote: "+14 pts vs prior",
            },
          ],
        },
        // Hallucinated metricId and invented number (99%)
        {
          title: "Alternate picking hit 99% precision",
          detail: "Alternate picking precision reached 99% across 120 BPM runs.",
          citations: [
            {
              metricId: "picking.invented_metric",
              claimedValue: 99,
              quote: "picking reached 99%",
            },
          ],
        },
      ],
      bottlenecks: [
        // Valid backed bottleneck ("bends averaged 18 cents flat")
        {
          skill: "bends",
          drillType: "bend",
          title: "Bends averaged 18 cents flat",
          detail: "Measured bend peaks averaged 18 cents flat (64/100 bend accuracy).",
          citations: [
            {
              metricId: "bends.mean_signed_cents",
              claimedValue: -18,
              quote: "bends averaged 18 cents flat",
            },
          ],
        },
        // Hallucinated wrong direction + wrong numeric value ("29 cents sharp" when measured is -18 flat)
        {
          skill: "vibrato",
          drillType: "vibrato",
          title: "Bends averaged 29 cents sharp",
          detail: "Bends overshot by 29 cents sharp and vibrato dropped to 41/100.",
          citations: [
            {
              metricId: "bends.mean_signed_cents",
              claimedValue: 29,
              quote: "bends averaged 29 cents sharp",
            },
          ],
        },
      ],
      nextSessionPlan: [
        {
          id: "coach-plan-bend-80",
          blockKind: "warmup",
          title: "Whole-step bend calibration",
          drillType: "bend",
          targetType: "drill",
          targetId: "drill-bend-whole",
          targetTempoBpm: 215, // Hallucinated BPM not anchored to any attempt/ceiling
          targetSpeedPercent: 80,
          durationMinutes: 10,
          rationale:
            "Bends averaged 18 cents flat. Also aim for 4.2 ms latency on every attack.",
          citations: [
            {
              metricId: "bends.mean_signed_cents",
              claimedValue: -18,
              quote: "bends averaged 18 cents flat",
            },
            {
              metricId: "nonexistent.metric",
              claimedValue: 4.2,
              quote: "4.2 ms latency",
            },
          ],
        },
      ],
    };

    // Strict mode throws CoachCitationValidationError
    expect(() =>
      validateAndSanitizeCoachOutput(hallucinatedOutput, telemetry, {
        mode: "reject",
      }),
    ).toThrow(CoachCitationValidationError);

    // Strip mode guarantees sanitized output contains ZERO unbacked claims
    const sanitized = validateAndSanitizeCoachOutput(hallucinatedOutput, telemetry, {
      mode: "strip",
    });

    expect(sanitized.validation.valid).toBe(false);
    expect(sanitized.validation.rejectedClaims.length).toBeGreaterThanOrEqual(4);
    expect(sanitized.validation.rejectedCitationCount).toBeGreaterThanOrEqual(3);

    // Hallucinated sentence ("7.4 Hz") stripped from summary while valid sentences remain
    expect(sanitized.review.summary).toContain("18 cents flat");
    expect(sanitized.review.summary).toContain("92/100");
    expect(sanitized.review.summary).not.toContain("7.4 Hz");

    // Hallucinated improvement stripped; valid legato improvement kept
    expect(sanitized.review.improvements).toHaveLength(1);
    expect(sanitized.review.improvements[0]?.title).toContain("92/100");

    // Hallucinated bottleneck stripped; valid "18 cents flat" bottleneck kept
    expect(sanitized.review.bottlenecks).toHaveLength(1);
    expect(sanitized.review.bottlenecks[0]?.title).toContain("18 cents flat");

    // Hallucinated tempo (215 BPM) cleared and unbacked rationale sentence ("4.2 ms") stripped
    expect(sanitized.review.nextSessionPlan[0]?.targetTempoBpm).toBeNull();
    expect(sanitized.review.nextSessionPlan[0]?.targetSpeedPercent).toBe(80);
    expect(sanitized.review.nextSessionPlan[0]?.rationale).toContain("18 cents flat");
    expect(sanitized.review.nextSessionPlan[0]?.rationale).not.toContain("4.2 ms");

    // Re-validating the sanitized output in strict reject mode MUST succeed!
    const rechecked = validateAndSanitizeCoachOutput(sanitized.review, telemetry, {
      mode: "reject",
    });
    expect(rechecked.validation.valid).toBe(true);
    expect(rechecked.validation.rejectedClaims).toHaveLength(0);
  });

  it("rejects inverted direction sign even when magnitude matches (e.g. '18 cents sharp' for -18 flat)", () => {
    const fixture = createSampleTelemetryFixture();
    const telemetry = buildCoachSessionTelemetry({
      sessions: fixture.sessions,
      attempts: fixture.attempts,
      skillSnapshots: fixture.skillSnapshots,
      sessionId: fixture.currentSessionId,
    });

    const invertedSignOutput: AICoachRawOutput = {
      headline: "Session review",
      summary: "Bends averaged 18 cents sharp today.",
      improvements: [],
      bottlenecks: [
        {
          skill: "bends",
          drillType: "bend",
          title: "Bends averaged 18 cents sharp",
          detail: "Bends overshot by 18 cents sharp.",
          citations: [
            {
              metricId: "bends.mean_signed_cents",
              claimedValue: 18,
              quote: "bends averaged 18 cents sharp",
            },
          ],
        },
      ],
      nextSessionPlan: [
        {
          id: "plan-1",
          blockKind: "warmup",
          title: "Bend calibration",
          drillType: "bend",
          targetType: "drill",
          targetTempoBpm: 80,
          targetSpeedPercent: 80,
          durationMinutes: 10,
          rationale: "Lock bends to target pitch.",
          citations: [],
        },
      ],
    };

    const res = validateAndSanitizeCoachOutput(invertedSignOutput, telemetry, {
      mode: "strip",
    });
    expect(res.validation.valid).toBe(false);
    expect(res.review.bottlenecks).toHaveLength(0);
    expect(res.review.summary).not.toContain("18 cents sharp");
  });

  it("runs server generateSessionCoachReview, logs AIUsage in SQLite, enforces AI policy, and feeds into Today's Daily Plan", async () => {
    const adapter = await createSqliteAdapter();
    try {
      const migrations = runMigrations(adapter);
      const repository = new GuitarHomeRepository(adapter);
      const fixture = createSampleTelemetryFixture();

      // Seed SQLite with sessions, drills, attempts, scores, note results, and skill snapshots
      for (const s of fixture.sessions) {
        repository.practiceSessions.create(s);
      }
      for (const rec of fixture.attempts) {
        if (rec.drill && !repository.drills.getById(rec.drill.id)) {
          repository.drills.create(rec.drill);
        }
        repository.attempts.create(rec.attempt);
        if (rec.score) repository.attemptScores.create(rec.score);
        for (const nr of rec.noteResults ?? []) {
          repository.noteResults.create(nr);
        }
      }
      for (const snap of fixture.skillSnapshots) {
        repository.skillSnapshots.create(snap);
      }

      // Enforce approved providers only (no Anthropic/Claude)
      expect(ApprovedAIProviderSchema.safeParse("openai").success).toBe(true);
      expect(ApprovedAIProviderSchema.safeParse("gemini").success).toBe(true);
      expect(ApprovedAIProviderSchema.safeParse("xai").success).toBe(true);
      expect(ApprovedAIProviderSchema.safeParse("anthropic").success).toBe(false);

      // Verify cost estimator works for approved providers
      const costEst = estimateCoachCost({
        provider: "gemini",
        model: "gemini-2.5-flash",
        metricCount: 20,
        attemptCount: 4,
      });
      expect(costEst.estimatedCostUsd).toBeGreaterThan(0);

      // Mock approved AIProvider (xAI/Grok) returning valid cited claims + 1 hallucinated claim to test live sanitization
      const mockXaiProvider: AIProvider = {
        id: "xai",
        defaultModel: "grok-3-mini",
        isConfigured: () => true,
        async generateStructured<T>(
          request: AIStructuredRequest<T>,
        ): Promise<AIStructuredResponse<T>> {
          const payload: AICoachRawOutput = {
            headline: "Tighten whole-step bends (18 cents flat) and bump legato to 117 BPM",
            summary:
              "Bends averaged 18 cents flat across your bend drill while legato evenness climbed to 92/100. Pick attack noise was 312 Hz.",
            improvements: [
              {
                title: "Legato hit 112 BPM clean ceiling",
                detail: "Verified 112 BPM clean ceiling with 92/100 legato evenness.",
                citations: [
                  {
                    metricId: "ceiling.drill-legato-dorian.bpm",
                    claimedValue: 112,
                    quote: "112 BPM clean ceiling",
                  },
                  {
                    metricId: "legato.evenness",
                    claimedValue: 92,
                    quote: "legato evenness 92/100",
                  },
                ],
              },
            ],
            bottlenecks: [
              {
                skill: "bends",
                drillType: "bend",
                title: "Whole-step bends averaged 18 cents flat",
                detail:
                  "Bend notes averaged 18 cents flat with 64/100 bend accuracy.",
                citations: [
                  {
                    metricId: "bends.mean_signed_cents",
                    claimedValue: -18,
                    quote: "bends averaged 18 cents flat",
                  },
                  {
                    metricId: "bends.accuracy",
                    claimedValue: 64,
                    quote: "64/100 bend accuracy",
                  },
                ],
              },
            ],
            nextSessionPlan: [
              {
                id: "coach-bend-warmup",
                blockKind: "warmup",
                title: "Whole-step Bend Pitch Lock",
                drillType: "bend",
                targetType: "drill",
                targetId: "drill-bend-whole",
                targetTempoBpm: 80,
                targetSpeedPercent: 80,
                durationMinutes: 12,
                rationale:
                  "Bends averaged 18 cents flat; practice at 80 BPM (80% speed) until 3 clean passes (≥ 85%).",
                citations: [
                  {
                    metricId: "bends.mean_signed_cents",
                    claimedValue: -18,
                    quote: "bends averaged 18 cents flat",
                  },
                ],
              },
              {
                id: "coach-legato-bump",
                blockKind: "review",
                title: "Dorian Legato Tempo Bump",
                drillType: "legato",
                targetType: "drill",
                targetId: "drill-legato-dorian",
                targetTempoBpm: 117,
                targetSpeedPercent: 100,
                durationMinutes: 15,
                rationale:
                  "Verified 112 BPM clean ceiling; step up to 117 BPM next session.",
                citations: [
                  {
                    metricId: "ceiling.drill-legato-dorian.bpm",
                    claimedValue: 112,
                    quote: "112 BPM clean ceiling",
                  },
                ],
              },
            ],
          };
          const parsed = request.schema.parse(payload);
          return {
            data: parsed,
            provider: "xai",
            model: "grok-3-mini",
            inputTokens: 920,
            outputTokens: 380,
            costEstimateUsd: 0.000466,
            executionMode: "live-api",
            rawText: JSON.stringify(parsed),
          };
        },
      };

      const ctx = {
        adapter,
        repository,
        migrations,
        dbPath: ":memory:",
      };
      const generated = await generateSessionCoachReview(ctx, {
        sessionId: fixture.currentSessionId,
        providerOverride: "xai",
        modelOverride: "grok-3-mini",
        providerInstance: mockXaiProvider,
        settingsOverride: {
          provider: "xai",
          model: "grok-3-mini",
          localEndpointUrl: "http://127.0.0.1:11434/v1",
          localModel: "local-dsp-hybrid",
          allowSimulatedFallback: true,
        },
        nowIso: "2026-12-16T19:00:00.000Z",
      });

      // Hallucinated "312 Hz" sentence stripped; verified claims preserved
      expect(generated.coachReview.review.summary).not.toContain("312 Hz");
      expect(generated.coachReview.review.summary).toContain("18 cents flat");
      expect(generated.coachReview.validation.verifiedCitationCount).toBeGreaterThanOrEqual(4);
      expect(generated.coachReview.citedMetrics.some((m) => m.metricId === "bends.mean_signed_cents")).toBe(true);

      // Verify AIUsage row persisted in SQLite with coach feature key
      const usageRows = repository.aiUsage.list();
      expect(usageRows).toHaveLength(1);
      expect(usageRows[0]?.provider).toBe("xai");
      expect(usageRows[0]?.feature).toBe(`coach:${fixture.currentSessionId}`);
      expect(usageRows[0]?.input_tokens).toBe(920);
      expect(usageRows[0]?.output_tokens).toBe(380);
      expect(usageRows[0]?.cost_estimate).toBeCloseTo(0.000466, 6);

      // Verify Today's Daily Plan automatically picks up the applied coach adjustments!
      const snapshot = loadStudioProgressSnapshot(
        repository,
        "2026-12-16T19:05:00.000Z",
      );
      expect(snapshot.latestCoachReview?.id).toBe(generated.coachReview.id);
      expect(snapshot.daily.plan.coachAdjustment).not.toBeNull();

      const warmupBlock = snapshot.daily.plan.blocks.find((b) => b.kind === "warmup");
      expect(warmupBlock?.coachAdjusted).toBe(true);
      expect(warmupBlock?.title).toBe("Whole-step Bend Pitch Lock");
      expect(warmupBlock?.coachTargetTempoBpm).toBe(80);
      expect(warmupBlock?.coachTargetSpeedPercent).toBe(80);
      expect(warmupBlock?.href).toContain("/drills?tab=bend");
      expect(warmupBlock?.href).toContain("tempo=80");
      expect(warmupBlock?.href).toContain("speed=80");

      const reviewBlock = snapshot.daily.plan.blocks.find((b) => b.kind === "review");
      expect(reviewBlock?.coachAdjusted).toBe(true);
      expect(reviewBlock?.coachTargetTempoBpm).toBe(117);
      expect(reviewBlock?.href).toContain("/drills?tab=legato");
      expect(reviewBlock?.href).toContain("tempo=117");

      // Toggling appliedToTodayPlan=false reverts Today's plan cleanly
      const paused = setCoachReviewAppliedState(
        ctx,
        generated.coachReview.id,
        false,
      );
      expect(paused?.appliedToTodayPlan).toBe(false);

      const snapshotAfterPause = loadStudioProgressSnapshot(
        repository,
        "2026-12-16T19:06:00.000Z",
      );
      expect(snapshotAfterPause.daily.plan.coachAdjustment).toBeNull();
      const defaultWarmup = snapshotAfterPause.daily.plan.blocks.find(
        (b) => b.kind === "warmup",
      );
      expect(defaultWarmup?.coachAdjusted).toBeUndefined();

      // Also verify direct pure-TS buildDailyPracticePlan with coachReview
      const purePlan = buildDailyPracticePlan({
        sessions: fixture.sessions,
        attempts: fixture.attempts,
        skillSnapshots: fixture.skillSnapshots,
        reviewItems: [],
        drills: [],
        songs: [],
        lessons: [],
        loops: [],
        progressions: [],
        phrases: [],
        coachReview: generated.coachReview,
        nowIso: "2026-12-16T19:05:00.000Z",
      });
      expect(purePlan.plan.coachAdjustment?.reviewId).toBe(generated.coachReview.id);
    } finally {
      adapter.close();
    }
  });
});
