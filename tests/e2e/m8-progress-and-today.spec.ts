import { expect, test } from "@playwright/test";

test.describe("Milestone 8: Progress Dashboard, Spaced Repetition & Today Daily Plan", () => {
  test("updates Progress Dashboard KPIs, 3-clean-pass ceiling, charts, take drilldown dialog, ReviewItem schedule & Today checklist (LOV-275, LOV-276)", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const createdAttemptIds: string[] = [];
    const createdReviewIds: string[] = [];
    const testDrillId = `drill-m8-e2e-legato-${Date.now()}`;
    const weakDrillId = `drill-m8-e2e-bend-${Date.now()}`;

    try {
      // 1. Seed 3 clean passes at 112 BPM for a legato drill -> unlocks 112 BPM clean tempo ceiling & "Bump tempo" cue
      for (let i = 0; i < 3; i += 1) {
        const res = await request.post("/api/attempts", {
          data: {
            target_type: "drill",
            target_id: testDrillId,
            tempo: 112,
            speed: 1.0,
            drill: {
              id: testDrillId,
              type: "legato",
              settings_json: { bpm: 112, pattern: "dorian_3nps" },
            },
            score: {
              pitch_accuracy: 94,
              bend_accuracy: null,
              vibrato_score: null,
              timing_offset_ms: -4.2,
              timing_sd_ms: 8.4,
              legato_evenness: 91 + i,
              chord_tone_targeting: null,
              overall: 92 + i,
            },
            note_results: [
              {
                expected_note_id: "n-1",
                detected_pitch: 62.02,
                cents_error: 2.0,
                onset_offset_ms: -3.5,
                detected: true,
                confidence: 0.96,
              },
              {
                expected_note_id: "n-2",
                detected_pitch: 64.01,
                cents_error: 1.0,
                onset_offset_ms: -4.9,
                detected: true,
                confidence: 0.94,
              },
            ],
          },
        });
        expect(res.ok()).toBe(true);
        const body = (await res.json()) as {
          attempt: { id: string };
          reviewItem: { id: string; interval: number } | null;
        };
        createdAttemptIds.push(body.attempt.id);
        if (body.reviewItem) {
          createdReviewIds.push(body.reviewItem.id);
          // Mastery takes space out review intervals
          expect(body.reviewItem.interval).toBeGreaterThanOrEqual(3);
        }
      }

      // 2. Seed a weak bend attempt (score 58%) and force its ReviewItem due now -> triggers "Retry at 80%" cue
      const weakRes = await request.post("/api/attempts", {
        data: {
          target_type: "drill",
          target_id: weakDrillId,
          tempo: 100,
          speed: 1.0,
          drill: {
            id: weakDrillId,
            type: "bend",
            settings_json: { string: 3, fret: 12, targetSemitones: 2 },
          },
          score: {
            pitch_accuracy: 65,
            bend_accuracy: 58,
            vibrato_score: null,
            timing_offset_ms: 14.5,
            timing_sd_ms: 19.2,
            legato_evenness: null,
            chord_tone_targeting: null,
            overall: 58,
          },
          note_results: [
            {
              expected_note_id: "bend-1",
              detected_pitch: 68.76,
              cents_error: -24.0,
              onset_offset_ms: 14.5,
              detected: true,
              confidence: 0.93,
            },
          ],
        },
      });
      expect(weakRes.ok()).toBe(true);
      const weakBody = (await weakRes.json()) as {
        attempt: { id: string };
        reviewItem: { id: string; interval: number } | null;
      };
      createdAttemptIds.push(weakBody.attempt.id);
      expect(weakBody.reviewItem).not.toBeNull();
      expect(weakBody.reviewItem!.interval).toBeLessThanOrEqual(1);
      createdReviewIds.push(weakBody.reviewItem!.id);

      // Make the weak drill due immediately (overdue by 1 day) so it appears in Today's due review queue
      const dueRes = await request.post("/api/review-items", {
        data: {
          id: weakBody.reviewItem!.id,
          target_type: "drill",
          target_id: weakDrillId,
          due_at: new Date(Date.now() - 86_400_000).toISOString(),
          interval: 1,
          ease: 2.3,
        },
      });
      expect(dueRes.ok()).toBe(true);

      // 3. Verify Progress Dashboard (/progress) charts, KPIs, clean tempo ceiling, filter & drilldown dialog
      await page.goto("/progress");
      await expect(page.getByTestId("progress-dashboard")).toBeVisible();
      await expect(page.getByTestId("kpi-weekly-minutes")).toContainText("min");
      await expect(page.getByTestId("kpi-streak")).toContainText("day");
      await expect(page.getByTestId("kpi-clean-ceiling")).toContainText("BPM");

      await expect(page.getByTestId("progress-skill-radar")).toBeVisible();
      await expect(page.getByTestId("progress-technique-trends")).toBeVisible();

      // Switch trend metric tabs (Bend -> Timing -> Legato)
      await page.getByTestId("trend-tab-timing").click();
      await expect(page.getByTestId("trend-tab-timing")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await page.getByTestId("trend-tab-legato").click();
      await expect(page.getByTestId("trend-tab-legato")).toHaveAttribute(
        "aria-selected",
        "true",
      );

      // Clean Tempo Ceiling card shows 112 BPM and Bump tempo cue
      const ceilingCard = page.getByTestId(`tempo-ceiling-card-${testDrillId}`);
      await expect(ceilingCard).toBeVisible();
      await expect(ceilingCard).toContainText("112 BPM");
      await expect(ceilingCard).toContainText("Bump to 117 BPM");

      // Filter attempt log by Clean Passes Only and inspect a take in native <dialog>
      await page.getByTestId("attempt-clean-only-checkbox").check();
      await expect(
        page.getByTestId(`attempt-log-row-${createdAttemptIds[0]}`),
      ).toBeVisible();
      await expect(
        page.getByTestId(`attempt-log-row-${weakBody.attempt.id}`),
      ).toHaveCount(0);

      await page.getByTestId(`inspect-attempt-btn-${createdAttemptIds[0]}`).click();
      await expect(page.getByTestId("attempt-detail-dialog")).toBeVisible();
      await expect(page.getByTestId("attempt-detail-dialog")).toContainText(
        "Note-Level Measurements (2)",
      );
      await page.getByTestId("close-attempt-detail-btn").click();
      await expect(page.getByTestId("attempt-detail-dialog")).not.toBeVisible();

      // 4. Verify "Today" Daily Practice Plan (/) with due ReviewItem, "Retry at 80%", checklist & End-of-Session Summary
      await page.goto("/");
      await expect(page.getByTestId("today-daily-plan")).toBeVisible();
      await expect(page.getByTestId("today-session-queue")).toBeVisible();
      await expect(page.getByTestId("today-block-warmup")).toBeVisible();
      await expect(page.getByTestId("today-block-repertoire")).toBeVisible();
      await expect(page.getByTestId("today-block-improv")).toBeVisible();
      await expect(page.getByTestId("today-block-review")).toBeVisible();

      // Weak bend item appears in spaced-repetition review queue with "Retry at 80%"
      const weakReviewRow = page.getByTestId(`review-item-row-${weakDrillId}`);
      await expect(weakReviewRow).toBeVisible();
      await expect(
        page.getByTestId(`review-retry-80-${weakDrillId}`),
      ).toBeVisible();

      // Toggle manual completion on Improv block and verify progress badge updates
      await page.getByTestId("today-toggle-block-improv").click();
      await expect(page.getByTestId("today-toggle-block-improv")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Complete & log today's session via End-of-Session Summary Card
      await expect(page.getByTestId("today-session-summary-card")).toBeVisible();
      await page
        .getByTestId("today-session-notes-input")
        .fill("M8 E2E session complete — bends slowed to 80%");
      await page.getByTestId("today-complete-session-btn").click();
      await expect(page.getByTestId("session-summary-status")).toBeVisible();
      await expect(page.getByTestId("session-closed-badge")).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      for (const id of createdAttemptIds) {
        await request.delete(`/api/attempts/${id}`);
      }
      for (const id of new Set(createdReviewIds)) {
        await request.delete(`/api/review-items/${id}`);
      }
    }
  });
});
