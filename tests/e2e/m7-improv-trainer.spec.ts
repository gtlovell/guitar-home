import { expect, test } from "@playwright/test";

test.describe("Milestone 7: Improvisation Trainer, Progression Editor & Fretboard Heatmap", () => {
  test("creates custom SQLite progressions, generates style phrases with variety & favorites, updates chord heatmap in sync, and controls built-in backing mixer (LOV-272, LOV-273, LOV-274)", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    // Snapshot existing custom progressions and phrases for spotless cleanup
    const beforeProgsRes = await request.get("/api/progressions");
    expect(beforeProgsRes.ok()).toBe(true);
    const beforeProgs = (await beforeProgsRes.json()) as {
      progressions: Array<{ id: string; isPreset?: boolean }>;
    };
    const beforeProgIds = new Set(beforeProgs.progressions.map((p) => p.id));

    const beforePhrasesRes = await request.get("/api/phrases?limit=200");
    expect(beforePhrasesRes.ok()).toBe(true);
    const beforePhrases = (await beforePhrasesRes.json()) as {
      phrases: Array<{ id: string }>;
    };
    const beforePhraseIds = new Set(beforePhrases.phrases.map((p) => p.id));

    try {
      await page.goto("/improv");
      await expect(
        page.getByRole("heading", { level: 1, name: "Improv" }),
      ).toBeVisible();
      await expect(page.getByTestId("improv-trainer-studio")).toBeVisible();

      // 1. LOV-272: Verify all 6 built-in session progressions render
      for (const presetId of [
        "preset-2-chord-funk-jam",
        "preset-jazz-ii-v-i",
        "preset-12-bar-blues",
        "preset-12-bar-minor-blues",
        "preset-urban-neo-soul",
        "preset-pop-canon",
      ]) {
        await expect(page.getByTestId(`progression-card-${presetId}`)).toBeVisible();
      }

      // Create & save a custom fusion progression with slash chords and altered dominants to SQLite
      await page.getByTestId("progression-new-btn").click();
      await expect(page.getByTestId("progression-editor-drawer")).toBeVisible();
      await page.getByTestId("editor-prog-name").fill("E2E Fusion Lydian Jam");
      await page.getByTestId("editor-prog-key").fill("E Lydian");
      await page.getByTestId("editor-prog-tempo").fill("116");
      await page.getByTestId("editor-chord-1-1").fill("Emaj7#11");
      await page.getByTestId("editor-chord-2-1").fill("F#13");
      await page.getByTestId("editor-chord-3-1").fill("D/F#");
      await page.getByTestId("editor-chord-4-1").fill("B7alt");
      await page.getByTestId("editor-save-progression-btn").click();

      await expect(page.getByTestId("progression-saved-badge")).toContainText(
        "E2E Fusion Lydian Jam",
      );

      // Reload /improv and confirm custom progression persisted in SQLite
      await page.reload();
      await expect(
        page.getByRole("option", { name: /E2E Fusion Lydian Jam/ }),
      ).toBeVisible();
      await page.getByRole("option", { name: /E2E Fusion Lydian Jam/ }).click();

      // 2. LOV-273: Switch styles, fret blocks, allowed strings, generate fresh phrases & star favorite
      await page.getByTestId("style-btn-fusion_legato").click();
      await page.getByTestId("improv-fret-block-select").selectOption("10-15");
      await page.getByTestId("difficulty-btn-4").click();
      await expect(page.getByTestId("improv-difficulty-value")).toHaveText("Level 4/5");

      const firstFp = await page
        .getByTestId("phrase-fingerprint-badge")
        .innerText();
      await page.getByTestId("improv-generate-phrase-btn").click();
      const secondFp = await page
        .getByTestId("phrase-fingerprint-badge")
        .innerText();
      expect(secondFp).not.toBe(firstFp);
      await expect(page.getByTestId("phrase-chord-tone-ratio")).toContainText("%");

      // Favorite active phrase and verify History drawer displays it
      await page.getByTestId("improv-favorite-btn").click();
      await expect(page.getByTestId("improv-favorite-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("improv-history-toggle-btn").click();
      await expect(page.getByTestId("phrase-history-drawer")).toBeVisible();
      await page.getByTestId("history-filter-favorites").click();
      await expect(page.getByTestId("phrase-history-drawer")).toContainText(
        "E2E Fusion Lydian Jam",
      );

      // 3. LOV-274: Click chords in timeline strip and confirm Fretboard Heatmap + Scale Badge update immediately
      await expect(page.getByTestId("active-chord-scale-badge")).toContainText(
        "Emaj7#11",
      );
      await expect(page.getByTestId("fretboard-hot-zone")).toBeVisible();

      await page.getByTestId("chord-span-3").click();
      await expect(page.getByTestId("active-chord-scale-badge")).toContainText(
        "B7alt",
      );
      await expect(page.getByTestId("active-chord-scale-badge")).toContainText(
        "Altered",
      );

      // Verify staff + tab player (`alphaTab`) rendered the generated phrase
      await expect(page.getByTestId("alphatab-lesson-player")).toBeVisible();
      await expect(page.getByTestId("lesson-player-title")).toContainText(
        "E2E Fusion Lydian Jam",
      );

      // Test built-in backing mixer: independently mute guitar demo & keys, scale speed to 75%, play & pause
      await page.getByTestId("backing-mute-guitar").click();
      await expect(page.getByTestId("backing-mute-guitar")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("backing-mute-keys").click();
      await expect(page.getByTestId("backing-mute-keys")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("backing-speed-75").click();
      await expect(page.getByTestId("backing-effective-bpm")).toContainText("87 BPM");

      await page.getByTestId("backing-play-toggle").click();
      await expect(page.getByTestId("backing-play-toggle")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("backing-play-toggle").click();
      await expect(page.getByTestId("backing-play-toggle")).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      // Verify shareable deterministic seed URL updates location & restores exact phrase on reload
      await page.getByTestId("improv-share-seed-btn").click();
      await expect(page).toHaveURL(/seed=\d+/);
      const sharedFp = await page
        .getByTestId("phrase-fingerprint-badge")
        .innerText();
      await page.reload();
      await expect(page.getByTestId("phrase-fingerprint-badge")).toHaveText(
        sharedFp,
      );

      expect(errors).toEqual([]);
    } finally {
      // Clean up test phrases & custom progressions from SQLite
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

      const afterProgsRes = await request.get("/api/progressions");
      if (afterProgsRes.ok()) {
        const data = (await afterProgsRes.json()) as {
          progressions: Array<{ id: string; isPreset?: boolean }>;
        };
        for (const prog of data.progressions) {
          if (!beforeProgIds.has(prog.id) && !prog.isPreset) {
            await request.delete(
              `/api/progressions/${encodeURIComponent(prog.id)}`,
            );
          }
        }
      }
    }
  });
});
