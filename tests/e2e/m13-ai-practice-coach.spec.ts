import { expect, test } from "@playwright/test";

test.describe("Milestone 13: Measured AI Practice Coach (LOV-290)", () => {
  test("generates citation-validated post-session AI coach review, logs AIUsage, feeds drills & tempo targets into Today's plan, and persists across reload", async ({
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
    const uniqueTag = Date.now().toString(36);
    const legatoDrillId = `drill-m13-legato-${uniqueTag}`;
    const bendDrillId = `drill-m13-bend-${uniqueTag}`;

    try {
      // 1. Seed 3 clean legato passes at 112 BPM -> unlocks 112 BPM clean tempo ceiling & bump to 117 BPM
      for (let i = 0; i < 3; i += 1) {
        const res = await request.post("/api/attempts", {
          data: {
            target_type: "drill",
            target_id: legatoDrillId,
            tempo: 112,
            speed: 1.0,
            drill: {
              id: legatoDrillId,
              type: "legato",
              settings_json: { bpm: 112, pattern: "dorian_3nps" },
            },
            score: {
              pitch_accuracy: 95,
              bend_accuracy: null,
              vibrato_score: null,
              timing_offset_ms: -2.0,
              timing_sd_ms: 7.5,
              legato_evenness: 93,
              chord_tone_targeting: null,
              overall: 93,
            },
            note_results: [
              {
                expected_note_id: "leg-1",
                detected_pitch: 62.02,
                cents_error: 2.0,
                onset_offset_ms: -2.0,
                detected: true,
                confidence: 0.96,
              },
            ],
          },
        });
        expect(res.ok()).toBe(true);
        const body = (await res.json()) as {
          attempt: { id: string };
          reviewItem: { id: string } | null;
        };
        createdAttemptIds.push(body.attempt.id);
        if (body.reviewItem) createdReviewIds.push(body.reviewItem.id);
      }

      // 2. Seed a bend drill take whose NoteResults average -18.0 cents ("18.0 cents flat")
      const bendRes = await request.post("/api/attempts", {
        data: {
          target_type: "drill",
          target_id: bendDrillId,
          tempo: 100,
          speed: 1.0,
          drill: {
            id: bendDrillId,
            type: "bend",
            settings_json: { string: 3, fret: 12, targetSemitones: 2 },
          },
          score: {
            pitch_accuracy: 72,
            bend_accuracy: 62,
            vibrato_score: null,
            timing_offset_ms: 11.0,
            timing_sd_ms: 15.0,
            legato_evenness: null,
            chord_tone_targeting: null,
            overall: 62,
          },
          note_results: [
            {
              expected_note_id: "bend-1",
              detected_pitch: 68.8,
              cents_error: -20.0,
              onset_offset_ms: 10.0,
              detected: true,
              confidence: 0.95,
            },
            {
              expected_note_id: "bend-2",
              detected_pitch: 68.84,
              cents_error: -16.0,
              onset_offset_ms: 12.0,
              detected: true,
              confidence: 0.94,
            },
            {
              expected_note_id: "bend-3",
              detected_pitch: 68.82,
              cents_error: -18.0,
              onset_offset_ms: 11.0,
              detected: true,
              confidence: 0.95,
            },
          ],
        },
      });
      expect(bendRes.ok()).toBe(true);
      const bendBody = (await bendRes.json()) as {
        attempt: { id: string };
        reviewItem: { id: string } | null;
      };
      createdAttemptIds.push(bendBody.attempt.id);
      if (bendBody.reviewItem) createdReviewIds.push(bendBody.reviewItem.id);

      // 3. Visit Today (/) and generate the Measured AI Practice Coach review
      await page.goto("/");
      await expect(page.getByTestId("ai-practice-coach-panel")).toBeVisible();
      await expect(page.getByTestId("coach-cost-estimate")).toContainText("Est. $");

      await page.getByTestId("generate-coach-review-btn").click();
      await expect(page.getByTestId("coach-review-body")).toBeVisible({
        timeout: 15000,
      });

      // Verify zero unbacked claims, logged cost, and exact cited bend metric ("18.0 cents flat")
      await expect(page.getByTestId("coach-validation-badge")).toContainText(
        "0 unbacked",
      );
      await expect(page.getByTestId("coach-usage-badge")).toContainText("Logged $");
      await expect(page.getByTestId("coach-bottlenecks-list")).toContainText(
        "18.0 cents flat",
      );
      await expect(page.getByTestId("coach-applied-badge")).toBeVisible();

      // Expand native <details> verified citations drawer and verify bends.mean_signed_cents
      const details = page.getByTestId("coach-cited-metrics-details");
      await details.locator("summary").click();
      await expect(
        page.getByTestId("coach-cited-metric-bends.mean_signed_cents"),
      ).toBeVisible();

      // 4. Verify Today's Daily Plan immediately reflects the Coach Plan adjustments
      await expect(
        page.getByTestId("today-coach-plan-active-badge"),
      ).toBeVisible();
      await expect(
        page.getByTestId("today-block-coach-badge-warmup"),
      ).toBeVisible();

      // Reload Today and confirm the persisted coach review & Today override survive reload
      await page.reload();
      await expect(
        page.getByTestId("today-coach-plan-active-badge"),
      ).toBeVisible();
      await expect(page.getByTestId("coach-review-body")).toBeVisible();

      // Pause Today Override -> Coach badge disappears; re-apply -> reappears
      await page.getByTestId("coach-toggle-apply-plan-btn").click();
      await expect(
        page.getByTestId("today-coach-plan-active-badge"),
      ).toHaveCount(0);
      await page.getByTestId("coach-toggle-apply-plan-btn").click();
      await expect(
        page.getByTestId("today-coach-plan-active-badge"),
      ).toBeVisible();

      // 5. Verify Progress Dashboard (/progress) also displays the AI Practice Coach review
      await page.goto("/progress");
      await expect(page.getByTestId("ai-practice-coach-panel")).toBeVisible();
      await expect(page.getByTestId("coach-review-body")).toBeVisible();

      // 6. Verify Settings (/settings) AIUsage table logged the coach call
      await page.goto("/settings");
      await expect(page.getByTestId("ai-usage-log-table")).toContainText("coach");

      expect(errors).toEqual([]);
    } finally {
      // Turn off coach override on today's review so it doesn't pollute subsequent tests
      const coachRes = await request.get("/api/ai/coach").catch(() => null);
      if (coachRes?.ok()) {
        const coachData = (await coachRes.json()) as {
          latestReview: { id: string; appliedToTodayPlan: boolean } | null;
        };
        if (coachData.latestReview?.appliedToTodayPlan) {
          await request
            .patch("/api/ai/coach", {
              data: {
                reviewId: coachData.latestReview.id,
                appliedToTodayPlan: false,
              },
            })
            .catch(() => undefined);
        }
      }
      for (const attId of createdAttemptIds) {
        await request.delete(`/api/attempts/${attId}`).catch(() => undefined);
      }
      for (const revId of createdReviewIds) {
        await request.delete(`/api/review-items/${revId}`).catch(() => undefined);
      }
    }
  });
});
