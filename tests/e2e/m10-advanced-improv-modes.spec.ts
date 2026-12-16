import { expect, test } from "@playwright/test";

test.describe("Milestone 10: Advanced Improv Training Modes (LOV-280, LOV-281, LOV-282)", () => {
  test("drills locked phrase through auto tempo ramp & visual fade, scores Call & Response with blue IN & green targets, and checks blind Ear Training with ReviewItem sync", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    // Snapshot existing phrases so we clean up test phrases cleanly afterwards
    const beforePhrasesRes = await request.get("/api/phrases?limit=200");
    expect(beforePhrasesRes.ok()).toBe(true);
    const beforePhrases = (await beforePhrasesRes.json()) as {
      phrases: Array<{ id: string }>;
    };
    const beforePhraseIds = new Set(beforePhrases.phrases.map((p) => p.id));

    try {
      await page.goto("/improv");
      await expect(page.getByTestId("improv-mode-tablist")).toBeVisible();

      // =====================================================================
      // 1. LOV-280: Training Mode (Lock phrase, Auto Tempo Ramp & Visual Fade)
      // =====================================================================
      await page.getByTestId("improv-mode-tab-training").click();
      await expect(page.getByTestId("training-mode-panel")).toBeVisible();

      // Lock active phrase & configure compact 60% -> +20% -> 100% (1 pass/stage) ramp
      await page.getByTestId("training-lock-phrase-btn").click();
      await expect(page.getByTestId("training-lock-status")).toContainText("Locked");
      await page.getByTestId("training-start-speed-input").fill("60");
      await page.getByTestId("training-step-speed-input").fill("20");
      await page.getByTestId("training-target-speed-input").fill("100");
      await page.getByTestId("training-passes-required-input").fill("1");
      await expect(page.getByTestId("training-current-speed")).toHaveText("60%");
      await expect(page.getByTestId("training-fade-stage-badge")).toContainText(
        "Full Guide",
      );
      await expect(page.getByTestId("alphatab-lesson-player")).toBeVisible();

      // A sloppy take must hold at 60% & keep Full Guide
      await page.getByTestId("training-simulate-sloppy-btn").click();
      await expect(page.getByTestId("training-latest-evaluation")).toBeVisible();
      await expect(page.getByTestId("training-current-speed")).toHaveText("60%");
      await expect(page.getByTestId("training-fade-stage-badge")).toContainText(
        "Full Guide",
      );

      // First clean pass at 60% auto-ramps to 80% AND fades Full Guide -> Chords Only
      await page.getByTestId("training-simulate-clean-btn").click();
      await expect(page.getByTestId("training-current-speed")).toHaveText("80%");
      await expect(page.getByTestId("training-fade-stage-badge")).toContainText(
        "Chords Only",
      );
      await expect(
        page.getByTestId("training-chords-only-placeholder"),
      ).toBeVisible();
      await expect(page.getByTestId("alphatab-lesson-player")).toHaveCount(0);
      await expect(page.getByTestId("training-persisted-badge")).toBeVisible();
      await expect(page.getByTestId("training-clean-ceiling")).toContainText("BPM");

      // Second clean pass at 80% auto-ramps to 100% AND fades Chords Only -> Hidden
      await page.getByTestId("training-simulate-clean-btn").click();
      await expect(page.getByTestId("training-current-speed")).toHaveText("100%");
      await expect(page.getByTestId("training-fade-stage-badge")).toContainText(
        "Hidden",
      );
      await expect(
        page.getByTestId("training-hidden-memory-placeholder"),
      ).toBeVisible();

      // =====================================================================
      // 2. LOV-281: Call-and-Response Mode (Blue IN, Green Targets & Groove)
      // =====================================================================
      await page.getByTestId("improv-mode-tab-call-response").click();
      await expect(page.getByTestId("call-response-panel")).toBeVisible();
      await expect(page.getByTestId("cr-entry-note-badge")).toContainText("Blue IN:");
      await expect(page.getByTestId("cr-landing-targets-badge")).toContainText(
        "Green Targets",
      );

      // Verify fretboard SVG renders blue entry_note & green landing_target cells
      await expect(
        page.locator('[data-heatmap-role="entry_note"]').first(),
      ).toBeVisible();
      await expect(
        page.locator('[data-heatmap-role="landing_target"]').first(),
      ).toBeVisible();

      // Score a guide-tone DI response and confirm chord-tone targeting, groove pocket, resolution, and SQLite save
      await page.getByTestId("cr-simulate-guide-tones-btn").click();
      await expect(page.getByTestId("cr-evaluation-card")).toBeVisible();
      await expect(page.getByTestId("cr-chord-tone-score")).toContainText("%");
      await expect(page.getByTestId("cr-groove-pocket")).toContainText("ms");
      await expect(page.getByTestId("cr-resolution-score")).toContainText("%");
      await expect(page.getByTestId("cr-persisted-badge")).toBeVisible();

      // =====================================================================
      // 3. LOV-282: Ear-Training Mode (Hidden Notation, 50/75/100%, Peek, DI)
      // =====================================================================
      await page.getByTestId("improv-mode-tab-ear").click();
      await expect(page.getByTestId("ear-training-panel")).toBeVisible();
      await expect(page.getByTestId("ear-visibility-status")).toContainText(
        "Fully Blind",
      );
      // Staff/tab and heatmap MUST be strictly hidden while blind
      await expect(page.getByTestId("ear-hidden-notation-card")).toBeVisible();
      await expect(page.getByTestId("alphatab-lesson-player")).toHaveCount(0);
      await expect(page.locator("[data-heatmap-role]")).toHaveCount(0);

      // Toggle "Show starting note only" middle-difficulty hint
      await page.getByTestId("ear-starting-note-toggle").click();
      await expect(page.getByTestId("ear-starting-note-hint-pill")).toBeVisible();
      await expect(page.getByTestId("alphatab-lesson-player")).toHaveCount(0);
      await expect(page.locator("[data-heatmap-role]")).toHaveCount(0);

      // Switch speeds 50% -> 100% -> 75%
      await page.getByTestId("ear-speed-50").click();
      await expect(page.getByTestId("ear-speed-50")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("ear-speed-100").click();
      await expect(page.getByTestId("ear-speed-100")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("ear-speed-75").click();

      // Run DI ear check while blind and verify note-match scoring & ReviewItem sync
      await page.getByTestId("ear-simulate-clean-btn").click();
      await expect(page.getByTestId("ear-evaluation-card")).toBeVisible();
      await expect(page.getByTestId("ear-note-match-score")).toContainText("%");
      await expect(page.getByTestId("ear-review-persisted-badge")).toBeVisible();

      // Hold-to-peek temporarily shows notation and re-hides on release
      await page.getByTestId("ear-hold-peek-btn").dispatchEvent("pointerdown");
      await expect(page.getByTestId("alphatab-lesson-player")).toBeVisible();
      await page.getByTestId("ear-hold-peek-btn").dispatchEvent("pointerup");
      await expect(page.getByTestId("alphatab-lesson-player")).toHaveCount(0);

      // Reveal toggle persistently reveals staff/tab and heatmap
      await page.getByTestId("ear-reveal-btn").click();
      await expect(page.getByTestId("alphatab-lesson-player")).toBeVisible();
      await expect(page.locator("[data-heatmap-role]").first()).toBeVisible();

      // Verify ReviewItem queue API received the ear-training review item
      const reviewRes = await request.get("/api/review-items");
      expect(reviewRes.ok()).toBe(true);
      const reviewData = (await reviewRes.json()) as {
        reviewItems: Array<{ item: { target_id: string } }>;
      };
      expect(
        reviewData.reviewItems.some((r) => r.item.target_id.includes("drill-ear-")),
      ).toBe(true);

      expect(errors).toEqual([]);
    } finally {
      const afterPhrasesRes = await request.get("/api/phrases?limit=200");
      if (afterPhrasesRes.ok()) {
        const data = (await afterPhrasesRes.json()) as {
          phrases: Array<{ id: string }>;
        };
        for (const p of data.phrases) {
          if (!beforePhraseIds.has(p.id)) {
            await request.delete(`/api/phrases/${encodeURIComponent(p.id)}`);
          }
        }
      }
    }
  });
});
