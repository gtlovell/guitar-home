import { expect, test } from "@playwright/test";

test.describe("Milestone 6: Technique Drills, Objective Scoring & Persistence", () => {
  test("runs Bend, Vibrato, Legato, and Funk Timing drills, overlays errors on tab/fretboard, and persists takes to SQLite & Progress (LOV-269, LOV-270, LOV-271)", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    // Record pre-existing attempt IDs so we clean up only attempts created by this test
    const beforeRes = await request.get("/api/attempts?limit=200");
    expect(beforeRes.ok()).toBe(true);
    const beforeData = (await beforeRes.json()) as {
      attempts: Array<{ id: string }>;
    };
    const beforeIds = new Set(beforeData.attempts.map((a) => a.id));

    try {
      await page.goto("/drills");
      await expect(
        page.getByRole("heading", { level: 1, name: "Drills" }),
      ).toBeVisible();
      await expect(page.getByTestId("technique-drills-studio")).toBeVisible();

      // Verify configurable ScoringConfig panel opens and accepts custom thresholds
      await page.getByTestId("toggle-scoring-thresholds-btn").click();
      await expect(page.getByTestId("scoring-thresholds-panel")).toBeVisible();
      await expect(page.getByTestId("cfg-bend-tol")).toHaveValue("10");

      // 1. LOV-269: Bend Intonation Drill (slow expressive bend excluding travel frames)
      await page.getByTestId("bend-play-reference-btn").click();
      await expect(page.getByTestId("reference-pitch-status")).toBeVisible();

      await page.getByTestId("bend-run-slow-btn").click();
      await expect(page.getByTestId("bend-diagnostics-grid")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("bend-travel-excluded-count")).toContainText(
        "travel frames excluded",
      );
      await expect(page.getByTestId("take-summary-card")).toBeVisible();
      await expect(page.getByTestId("attempt-persisted-badge")).toHaveText(
        "Saved to SQLite",
      );

      // 2. LOV-269: Vibrato Control Drill (live oscillation ribbon & 4-7 Hz rate zone)
      await page.getByTestId("drill-tab-vibrato").click();
      await expect(page.getByTestId("drill-panel-vibrato")).toBeVisible();
      await page.getByTestId("vibrato-run-clean-btn").click();
      await expect(page.getByTestId("vibrato-rate-badge")).toContainText(
        "In Zone",
        { timeout: 15_000 },
      );
      await expect(page.getByTestId("vibrato-evenness-badge")).toContainText(
        "Evenness",
      );
      await expect(page.getByTestId("attempt-persisted-badge")).toHaveText(
        "Saved to SQLite",
      );

      // 3. LOV-270: Legato Evenness Drill (IOI + picked vs H/P amplitude balance)
      await page.getByTestId("drill-tab-legato").click();
      await expect(page.getByTestId("drill-panel-legato")).toBeVisible();
      await page.getByTestId("legato-run-clean-btn").click();
      await expect(page.getByTestId("legato-diagnostics-panel")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("legato-amp-balance-value")).toContainText(
        "dB",
      );
      await expect(page.getByTestId("attempt-persisted-badge")).toHaveText(
        "Saved to SQLite",
      );

      // 4. LOV-270: Funk Timing & Groove Drill (early/late histogram, bias separated from SD, gap-click)
      await page.getByTestId("drill-tab-timing").click();
      await expect(page.getByTestId("drill-panel-timing")).toBeVisible();
      await page.getByTestId("timing-gap-click-checkbox").check();

      // Run rushing take -> verify Rushing label separated from SD consistency
      await page.getByTestId("timing-run-rushing-btn").click();
      await expect(page.getByTestId("timing-offset-histogram")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("timing-bias-label")).toContainText(
        "Rushing",
      );
      await expect(
        page.getByTestId("timing-consistency-sd-card"),
      ).toContainText("Separate from Bias");

      // Run tight pocket take -> verify In Pocket & SQLite persistence
      await page.getByTestId("timing-run-pocket-btn").click();
      await expect(page.getByTestId("timing-bias-label")).toContainText(
        "In Pocket",
        { timeout: 15_000 },
      );
      await expect(page.getByTestId("attempt-persisted-badge")).toHaveText(
        "Saved to SQLite",
      );

      // Reload /drills and confirm persisted attempts survive in SQLite
      await page.reload();
      await expect(page.getByTestId("drill-attempts-history")).toContainText(
        "BEND",
      );
      await expect(page.getByTestId("drill-attempts-history")).toContainText(
        "TIMING",
      );

      // 5. LOV-271: Score a lesson take on /songs and verify note-level overlays on tab & fretboard
      await page.goto("/songs");
      await expect(page.getByTestId("lesson-studio-panel")).toBeVisible();
      await page.getByTestId("lesson-score-take-btn").click();
      await expect(page.getByTestId("tab-note-feedback-overlay")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("take-summary-card")).toBeVisible();
      await expect(page.getByTestId("attempt-persisted-badge")).toHaveText(
        "Saved to SQLite",
      );

      // 6. Verify /progress reflects persisted AttemptScore & SkillSnapshot records
      await page.goto("/progress");
      await expect(
        page.getByTestId("progress-benchmarks-section"),
      ).toBeVisible();
      await expect(
        page.getByTestId("progress-skill-row-bend_accuracy"),
      ).toContainText("/100");
      await expect(
        page.getByTestId("progress-skill-row-timing_offset_ms"),
      ).toContainText("ms");
      await expect(page.getByTestId("progress-recent-attempts")).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      const afterRes = await request.get("/api/attempts?limit=200");
      if (afterRes.ok()) {
        const afterData = (await afterRes.json()) as {
          attempts: Array<{ id: string }>;
        };
        for (const att of afterData.attempts) {
          if (!beforeIds.has(att.id)) {
            await request.delete(`/api/attempts/${att.id}`);
          }
        }
      }
    }
  });
});
