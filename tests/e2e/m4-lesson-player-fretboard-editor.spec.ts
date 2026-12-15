import { expect, test } from "@playwright/test";
import { encodeMonoWavPcm16 } from "../../src/core/audio/wav";

function createTestRiffWav(durationSeconds = 5, sampleRate = 22050): Buffer {
  const frames = Math.round(durationSeconds * sampleRate);
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    const env = i < 200 ? i / 200 : i > frames - 200 ? (frames - i) / 200 : 1;
    samples[i] =
      (0.35 * Math.sin(2 * Math.PI * 293.66 * t) +
        0.15 * Math.sin(2 * Math.PI * 587.33 * t)) *
      env;
  }
  return Buffer.from(encodeMonoWavPcm16(samples, sampleRate));
}

test.describe("Milestone 4: Tab Renderer, Interactive 24-Fret Fretboard & Manual Lesson Editor", () => {
  test("renders synced alphaTab score, 24-fret fretboard with live DI overlay, and persists manual edits with undo/redo across reload (LOV-264, LOV-265, LOV-266)", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    let createdSongId: string | null = null;

    try {
      // Ensure clean built-in demo lesson before assertions
      await request.patch("/api/lessons/lesson-sample-fusion-01", {
        data: { resetDemo: true },
      });

      // Verify local Bravura music font is served cleanly under COOP/COEP
      const fontRes = await request.get("/alphatab/font/Bravura.woff2");
      expect(fontRes.ok()).toBe(true);

      await page.goto("/songs");
      await expect(page.getByTestId("lesson-studio-panel")).toBeVisible();
      await expect(page.getByTestId("alphatab-lesson-player")).toBeVisible();

      // 1. LOV-264: Verify alphaTab renders SVG staff + 6-string tab with synced playhead cursor
      await expect(
        page.getByTestId("alphatab-render-surface").locator("svg").first(),
      ).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("alphatab-playhead-cursor")).toBeVisible();

      // Verify confidence markers banner is visible for uncertain notes
      await expect(page.getByTestId("tab-confidence-markers")).toBeVisible();
      await expect(page.getByTestId("uncertain-note-pill-n-7")).toBeVisible();

      // Test "Practice at 60%", speed presets (50%, 75%, 100%)
      await page.getByTestId("lesson-practice-60-btn").click();
      await expect(page.getByTestId("lesson-speed-readout")).toHaveText("60%");
      await expect(page.getByTestId("transport-speed-value")).toHaveText("60%");

      await page.getByTestId("lesson-speed-75").click();
      await expect(page.getByTestId("lesson-speed-readout")).toHaveText("75%");

      await page.getByTestId("lesson-speed-50").click();
      await expect(page.getByTestId("lesson-speed-readout")).toHaveText("50%");

      await page.getByTestId("lesson-speed-100").click();
      await expect(page.getByTestId("lesson-speed-readout")).toHaveText("100%");

      // Click Bar 3 to seek transport cleanly
      await page.getByTestId("tab-bar-btn-3").click();
      await expect(page.getByTestId("lesson-playhead-bar")).toContainText("Bar 3");

      // Apply Bar-range click-to-loop (Bar 2 to Bar 3)
      await page.getByTestId("tab-loop-start-bar").selectOption("2");
      await page.getByTestId("tab-loop-end-bar").selectOption("3");
      await page.getByTestId("tab-apply-bar-loop").click();
      await expect(page.getByTestId("transport-loop")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByTestId("alphatab-loop-overlay-2")).toBeVisible();
      await expect(page.getByTestId("alphatab-loop-overlay-3")).toBeVisible();

      // 2. LOV-265: Verify 24-fret interactive fretboard, custom tuning, capo, and live DI overlay
      await expect(page.getByTestId("interactive-fretboard")).toBeVisible();
      await expect(page.getByTestId("fretboard-svg")).toContainText("24");
      await expect(page.getByTestId("fretboard-tuning-badge")).toContainText(
        "E A D G B e",
      );

      // Apply Capo 2 and Drop D tuning -> confirm capo bar renders
      await page.getByTestId("lesson-capo-select").selectOption("2");
      await expect(page.getByTestId("fretboard-capo-bar")).toBeVisible();
      await page.getByTestId("lesson-capo-select").selectOption("0");

      // Trigger live DI note detection on /settings and verify it highlights on the fretboard in /songs
      await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Audio & Settings" }).click();
      await page.getByTestId("tuner-test-E4").click();
      await expect(page.getByTestId("transport-live-pitch")).toContainText("E4");

      await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Songs & Lessons" }).click();
      await expect(page.getByTestId("fretboard-live-pitch-badge")).toContainText("E4");
      await expect(page.getByTestId("fretboard-live-pitch-primary")).toBeVisible();

      // 3. LOV-266: Timing-safe manual Tab & Lesson editing + adjacent-string move + SQLite undo/redo across reload
      // Select n-1 (S4/F12 = D4) and move to adjacent higher string (same pitch -> S3/F7 = D4)
      await page.getByTestId("lesson-note-row-n-1").click();
      await expect(page.getByTestId("inspector-note-pos")).toHaveText("S4 / F12");
      await expect(page.getByTestId("inspector-note-pitch")).toHaveText("D4");

      await page.getByTestId("move-note-higher-string-btn").click();
      await expect(page.getByTestId("inspector-note-pos")).toHaveText("S3 / F7");
      await expect(page.getByTestId("inspector-note-pitch")).toHaveText("D4");
      await expect(page.getByTestId("lesson-save-status")).toHaveText(
        "Saved to SQLite",
      );

      // Toggle bend articulation & edit fingering
      await page.getByTestId("inspector-tech-bend").click();
      await expect(page.getByTestId("inspector-tech-bend")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("inspector-left-finger-select").selectOption("2");
      await expect(page.getByTestId("lesson-save-status")).toHaveText(
        "Saved to SQLite",
      );

      // Add a new section and inline practice cue
      await page.getByTestId("new-section-name-input").fill("Coda Phrase");
      await page.getByTestId("new-section-start-input").fill("8.8");
      await page.getByTestId("new-section-end-input").fill("10.5");
      await page.getByTestId("add-section-btn").click();
      await expect(page.getByTestId("lesson-sections-editor")).toContainText(
        "Lesson Sections (3)",
      );
      await expect(
        page.getByRole("textbox", { name: "Section name for Coda Phrase" }),
      ).toHaveValue("Coda Phrase");

      await page.getByTestId("new-cue-bar-input").fill("2");
      await page.getByTestId("new-cue-text-input").fill("Keep thumb centered behind neck");
      await page.getByTestId("add-cue-btn").click();
      await expect(page.getByTestId("lesson-cues-editor")).toContainText(
        "Inline Practice Cues (5)",
      );
      await expect(
        page
          .getByTestId("lesson-cues-editor")
          .locator('input[value="Keep thumb centered behind neck"]'),
      ).toBeVisible();
      await expect(page.getByTestId("lesson-save-status")).toHaveText(
        "Saved to SQLite",
      );

      // Reload page and confirm all edits + undo/redo stack survived in SQLite
      await page.reload();
      await expect(page.getByTestId("lesson-studio-panel")).toBeVisible();
      await expect(page.getByTestId("lesson-note-row-n-1")).toContainText(
        "S3 / F7",
      );
      await expect(
        page.getByRole("textbox", { name: "Section name for Coda Phrase" }),
      ).toHaveValue("Coda Phrase");
      await expect(
        page
          .getByTestId("lesson-cues-editor")
          .locator('input[value="Keep thumb centered behind neck"]'),
      ).toBeVisible();

      // Verify persisted Undo & Redo work cleanly after reload
      await expect(page.getByTestId("lesson-undo-btn")).toBeEnabled();
      await page.getByTestId("lesson-undo-btn").click();
      await expect(page.getByTestId("lesson-cues-editor")).toContainText(
        "Inline Practice Cues (4)",
      );

      await expect(page.getByTestId("lesson-redo-btn")).toBeEnabled();
      await page.getByTestId("lesson-redo-btn").click();
      await expect(page.getByTestId("lesson-cues-editor")).toContainText(
        "Inline Practice Cues (5)",
      );

      // 4. Import a real audio song and attach a synced lesson locked to it
      await page.getByTestId("song-file-input").setInputFiles({
        name: "m4-sync-study.wav",
        mimeType: "audio/wav",
        buffer: createTestRiffWav(5, 22050),
      });
      await expect(page.getByTestId("active-song-title")).toHaveText(
        "m4 sync study",
      );

      const songsRes = await request.get("/api/songs");
      const songsData = (await songsRes.json()) as {
        songs: Array<{ id: string; title: string }>;
      };
      const imported = songsData.songs.find((s) => s.title === "m4 sync study");
      expect(imported).toBeDefined();
      createdSongId = imported!.id;

      await page.getByTestId("create-song-lesson-btn").click();
      await expect(page.getByTestId("lesson-player-title")).toContainText(
        "m4 sync study",
      );
      await page.getByTestId("lesson-practice-60-btn").click();
      await expect(page.getByTestId("transport-speed-value")).toHaveText("60%");

      expect(errors).toEqual([]);
    } finally {
      if (createdSongId) {
        await request.delete(`/api/songs/${createdSongId}`);
      }
      await request.patch("/api/lessons/lesson-sample-fusion-01", {
        data: { resetDemo: true },
      });
    }
  });
});
