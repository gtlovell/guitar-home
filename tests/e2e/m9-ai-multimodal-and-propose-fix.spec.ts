import { expect, test } from "@playwright/test";
import { encodeMonoWavPcm16 } from "../../src/core/audio/wav";

function createTestRiffWav(sampleRate = 22050): Buffer {
  const durationSec = 2.8;
  const totalFrames = Math.round(durationSec * sampleRate);
  const samples = new Float32Array(totalFrames);

  const notes = [
    { startSec: 0.15, endSec: 0.65, midi: 62, bend: 0 }, // D4
    { startSec: 0.78, endSec: 1.35, midi: 64, bend: 0 }, // E4
    { startSec: 1.48, endSec: 2.25, midi: 67, bend: 2 }, // G4 -> A4 whole-step bend
  ];

  for (const n of notes) {
    const startIdx = Math.round(n.startSec * sampleRate);
    const endIdx = Math.min(totalFrames, Math.round(n.endSec * sampleRate));
    let phase = 0;
    for (let i = startIdx; i < endIdx; i += 1) {
      const t = (i - startIdx) / sampleRate;
      const ramp =
        n.bend > 0 ? Math.max(0, Math.min(1, (t - 0.15) / 0.25)) : 0;
      const hz = 440 * Math.pow(2, (n.midi + n.bend * ramp - 69) / 12);
      phase += (2 * Math.PI * hz) / sampleRate;
      const env = Math.min(1, t / 0.015) * Math.exp(-t * 0.75);
      samples[i] =
        (0.55 * Math.sin(phase) + 0.25 * Math.sin(2 * phase)) * 0.65 * env;
    }
  }

  return Buffer.from(encodeMonoWavPcm16(samples, sampleRate));
}

test.describe("Milestone 9: AI Multimodal Lesson Generation, Provider Switching & Propose Fix", () => {
  test("switches AI providers in Settings, generates cached multimodal AI lesson, runs Propose Fix with diff/audition/undo, and tracks AIUsage costs", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    let createdSongId: string | null = null;
    const createdLessonIds: string[] = [];

    try {
      // 1. LOV-277: Switch AI Provider in Settings & verify persistence across reload
      await page.goto("/settings");
      await expect(page.getByTestId("ai-provider-config-section")).toBeVisible();
      await expect(page.getByTestId("ai-usage-tracker-section")).toBeVisible();

      // Switch to OpenAI, save, reload, and verify it stayed on OpenAI
      await page.getByTestId("ai-provider-option-openai").click();
      await page.getByTestId("save-ai-settings-btn").click();
      await expect(page.getByTestId("ai-active-provider-summary")).toContainText(
        "openai",
      );

      await page.reload();
      await expect(page.getByTestId("ai-active-provider-summary")).toContainText(
        "openai",
      );

      // Switch to Gemini (default audio+vision provider) and save
      await page.getByTestId("ai-provider-option-gemini").click();
      await page.getByTestId("save-ai-settings-btn").click();
      await expect(page.getByTestId("ai-active-provider-summary")).toContainText(
        "gemini",
      );

      // Clean up any leftover test songs from previously interrupted runs
      const existingSongsRes = await request.get("/api/songs");
      if (existingSongsRes.ok()) {
        const existingData = (await existingSongsRes.json()) as {
          songs: Array<{ id: string; title: string }>;
        };
        for (const s of existingData.songs) {
          if (s.title.startsWith("m9 multimodal riff")) {
            await request.delete(`/api/songs/${s.id}`).catch(() => undefined);
          }
        }
      }

      // 2. LOV-278: Import guitar clip & run Multimodal AI Song-to-Lesson with cost preview + local cache
      const uniqueTag = Date.now().toString(36);
      const uniqueTitle = `m9 multimodal riff ${uniqueTag}`;
      await page.goto("/songs");
      await page.getByTestId("song-file-input").setInputFiles({
        name: `m9-multimodal-riff-${uniqueTag}.wav`,
        mimeType: "audio/wav",
        buffer: createTestRiffWav(22050),
      });
      await expect(page.getByTestId("active-song-title")).toHaveText(
        uniqueTitle,
        { timeout: 10000 },
      );

      const songsRes = await request.get("/api/songs");
      const songsData = (await songsRes.json()) as {
        songs: Array<{ id: string; title: string }>;
      };
      const imported = songsData.songs.find((s) => s.title === uniqueTitle);
      expect(imported).toBeDefined();
      createdSongId = imported!.id;

      // Verify pre-flight cost estimate displays before running
      await expect(page.getByTestId("multimodal-ai-lesson-panel")).toBeVisible();
      await expect(page.getByTestId("ai-lesson-cost-estimate")).toContainText(
        "Est. $",
      );

      // Run Multimodal AI Lesson Generation
      await page.getByTestId("generate-ai-lesson-btn").click();
      await expect(page.getByTestId("ai-lesson-result-summary")).toContainText(
        "AI Lesson Ready",
        { timeout: 15000 },
      );
      await expect(page.getByTestId("lesson-ai-cost-badge")).toContainText(
        "AI (gemini:gemini-2.5-flash)",
      );

      // Capture generated AI lesson ID for cleanup
      const lessonsRes = await request.get(
        `/api/lessons?songId=${createdSongId}&includeDemo=false`,
      );
      const lessonsData = (await lessonsRes.json()) as {
        lessons: Array<{ lesson: { id: string; source: string } }>;
      };
      for (const rec of lessonsData.lessons) {
        createdLessonIds.push(rec.lesson.id);
      }
      expect(
        lessonsData.lessons.some((rec) => rec.lesson.source === "ai"),
      ).toBe(true);

      // Re-run identical passage -> MUST hit local cache with $0.00 rebilled
      await page.getByTestId("generate-ai-lesson-btn").click();
      await expect(page.getByTestId("ai-lesson-result-summary")).toContainText(
        "Cache Hit ($0.00 rebilled)",
        { timeout: 10000 },
      );

      // 3. LOV-279: Switch to Built-in Demo Lesson (which has uncertain notes < 0.7) and run Propose Fix
      await page
        .getByTestId("lesson-selector")
        .selectOption("lesson-sample-fusion-01");
      await expect(
        page.getByTestId("uncertain-notes-shortcut-banner"),
      ).toBeVisible();

      // Click one-click uncertain-note Propose Fix shortcut
      await page.getByTestId("uncertain-quick-propose-fix-btn").click();
      await expect(page.getByTestId("propose-fix-dialog")).toBeVisible();
      await expect(page.getByTestId("propose-fix-cost-estimate")).toContainText(
        "Est. $",
      );

      // Add guitarist hint and request fix proposal
      await page
        .getByTestId("propose-fix-hint-input")
        .fill("played higher on the B string with whole-step bend on beat 3");
      await page.getByTestId("run-propose-fix-btn").click();

      // Verify before/after diff table, fretboard toggle, and audition buttons appear
      await expect(page.getByTestId("propose-fix-review")).toBeVisible({
        timeout: 15000,
      });
      await expect(page.getByTestId("propose-fix-diff-table")).toBeVisible();
      await expect(page.getByTestId("propose-fix-usage-badge")).toContainText(
        "Logged $",
      );

      // Toggle Before / Proposed Fretboard comparison
      await page.getByTestId("diff-fretboard-before-btn").click();
      await expect(page.getByTestId("diff-fretboard-before-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("diff-fretboard-proposed-btn").click();
      await expect(
        page.getByTestId("diff-fretboard-proposed-btn"),
      ).toHaveAttribute("aria-pressed", "true");

      // Audition buttons should toggle without throwing audio errors
      await page.getByTestId("audition-proposed-btn").click();
      await page.getByTestId("audition-before-btn").click();

      // Accept the proposed fix (pushes onto undo history & closes dialog)
      const undoBeforeText = await page.getByTestId("lesson-undo-btn").innerText();
      await page.getByTestId("accept-propose-fix-btn").click();
      await expect(page.getByTestId("propose-fix-dialog")).not.toBeVisible();
      await expect(page.getByTestId("lesson-save-status")).toHaveText(
        "Saved to SQLite",
      );

      // Undo history incremented and clicking Undo reverts cleanly
      const undoAfterText = await page.getByTestId("lesson-undo-btn").innerText();
      expect(undoAfterText).not.toBe(undoBeforeText);
      await page.getByTestId("lesson-undo-btn").click();
      await expect(page.getByTestId("lesson-save-status")).toHaveText(
        "Saved to SQLite",
      );

      // Reset demo lesson back to clean defaults
      await page.getByTestId("lesson-reset-demo-btn").click();

      // 4. Verify cumulative AIUsage spend & logged calls appear in Settings
      await page.goto("/settings");
      await expect(page.getByTestId("ai-usage-log-table")).toBeVisible();
      const totalCalls = Number(
        await page.getByTestId("ai-usage-total-calls").innerText(),
      );
      expect(totalCalls).toBeGreaterThanOrEqual(2);
      await expect(page.getByTestId("ai-usage-total-cost")).not.toHaveText(
        "$0.0000",
      );

      expect(errors).toEqual([]);
    } finally {
      for (const lessonId of createdLessonIds) {
        await request.delete(`/api/lessons/${lessonId}`).catch(() => undefined);
      }
      if (createdSongId) {
        await request.delete(`/api/songs/${createdSongId}`).catch(() => undefined);
      }
      await request
        .put("/api/ai-settings", {
          data: { provider: "gemini", model: "gemini-2.5-flash" },
        })
        .catch(() => undefined);
    }
  });
});
