import { expect, test } from "@playwright/test";
import { encodeMonoWavPcm16 } from "../../src/core/audio/wav";

function createCleanGuitarRiffWav(sampleRate = 22050): Buffer {
  const durationSec = 3.2;
  const totalFrames = Math.round(durationSec * sampleRate);
  const samples = new Float32Array(totalFrames);

  // 4 distinct musical notes in A minor pentatonic (A3 -> C4 -> D4 -> E4 with whole-step bend on D4)
  const notes = [
    { startSec: 0.15, endSec: 0.7, midi: 57, bend: 0 }, // A3
    { startSec: 0.82, endSec: 1.38, midi: 60, bend: 0 }, // C4
    { startSec: 1.5, endSec: 2.35, midi: 62, bend: 2 }, // D4 -> E4 bend
    { startSec: 2.48, endSec: 3.05, midi: 64, bend: 0 }, // E4
  ];

  for (const n of notes) {
    const startIdx = Math.round(n.startSec * sampleRate);
    const endIdx = Math.min(totalFrames, Math.round(n.endSec * sampleRate));
    let phase = 0;
    for (let i = startIdx; i < endIdx; i += 1) {
      const t = (i - startIdx) / sampleRate;
      const ramp =
        n.bend > 0 ? Math.max(0, Math.min(1, (t - 0.18) / 0.25)) : 0;
      const midiFloat = n.midi + n.bend * ramp;
      const hz = 440 * Math.pow(2, (midiFloat - 69) / 12);
      phase += (2 * Math.PI * hz) / sampleRate;
      const attack = Math.min(1, t / 0.015);
      const decay = Math.exp(-t * 0.75);
      samples[i] =
        (0.55 * Math.sin(phase) +
          0.25 * Math.sin(2 * phase) +
          0.12 * Math.sin(3 * phase)) *
        0.65 *
        attack *
        decay;
    }
  }

  return Buffer.from(encodeMonoWavPcm16(samples, sampleRate));
}

test.describe("Milestone 5: Local Song-to-Lesson Transcription (Spotify Basic Pitch & Playability Solver)", () => {
  test("transcribes an imported guitar clip off the main thread into a playable M4 lesson with confidence badges, sections, cues & persistence (LOV-267, LOV-268)", async ({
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
      // 1. Verify local Basic Pitch TFJS assets and Web Worker are served cleanly under COOP/COEP
      const modelRes = await request.get("/models/basic-pitch/model.json");
      expect(modelRes.ok()).toBe(true);
      const shardRes = await request.get(
        "/models/basic-pitch/group1-shard1of1.bin",
      );
      expect(shardRes.ok()).toBe(true);
      const workerRes = await request.get("/workers/basic-pitch.worker.js");
      expect(workerRes.ok()).toBe(true);

      await page.goto("/songs");
      await expect(page.getByTestId("local-transcription-panel")).toBeVisible();

      // 2. Import clean guitar riff WAV into Song Library
      await page.getByTestId("song-file-input").setInputFiles({
        name: "m5-guitar-etude.wav",
        mimeType: "audio/wav",
        buffer: createCleanGuitarRiffWav(22050),
      });
      await expect(page.getByTestId("active-song-title")).toHaveText(
        "m5 guitar etude",
      );

      const songsRes = await request.get("/api/songs");
      const songsData = (await songsRes.json()) as {
        songs: Array<{ id: string; title: string }>;
      };
      const imported = songsData.songs.find(
        (s) => s.title === "m5 guitar etude",
      );
      expect(imported).toBeDefined();
      createdSongId = imported!.id;

      // 3. Inspect configurable electric-guitar sensitivity thresholds disclosure
      const disclosure = page.getByTestId("transcription-settings-disclosure");
      await disclosure.locator("summary").click();
      await expect(
        page.getByTestId("transcription-onset-threshold"),
      ).toBeVisible();
      await expect(
        page.getByTestId("transcription-frame-threshold"),
      ).toBeVisible();
      await expect(
        page.getByTestId("transcription-min-duration"),
      ).toBeVisible();

      // 4. Click "Generate Local Lesson" and verify UI stays responsive while Web Worker runs
      await page.evaluate(() => {
        const w = window as unknown as {
          __rafTicks: number;
          __rafRunning: boolean;
        };
        w.__rafTicks = 0;
        w.__rafRunning = true;
        const tick = () => {
          if (!w.__rafRunning) return;
          w.__rafTicks += 1;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      await page.getByTestId("generate-local-lesson-btn").click();

      // Wait for transcription result summary to appear
      await expect(
        page.getByTestId("transcription-result-summary"),
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByTestId("transcription-result-summary"),
      ).toContainText("Transcribed");

      const rafTicks = await page.evaluate(() => {
        const w = window as unknown as {
          __rafTicks: number;
          __rafRunning: boolean;
        };
        w.__rafRunning = false;
        return w.__rafTicks;
      });
      // Main UI thread kept rendering animation frames while worker transcribed
      expect(rafTicks).toBeGreaterThan(2);

      // 5. Verify generated Lesson immediately loaded in the M4 Lesson Player with alphaTab SVG, fretboard, notes, sections & cues
      await expect(page.getByTestId("lesson-player-title")).toContainText(
        "m5 guitar etude",
      );
      await expect(
        page.getByTestId("alphatab-render-surface").locator("svg").first(),
      ).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("interactive-fretboard")).toBeVisible();
      await expect(page.getByTestId("lesson-sections-editor")).toContainText(
        "Lesson Sections (1)",
      );
      await expect(
        page
          .getByTestId("lesson-sections-editor")
          .locator('input[type="text"]')
          .first(),
      ).toHaveValue(/Section 1/);
      await expect(
        page
          .getByTestId("lesson-cues-editor")
          .locator('input[type="text"]')
          .first(),
      ).toHaveValue(/Speed target|Dense run/i);

      // Confirm persisted lesson via API has timed notes with string/fret assignments, fingerings & confidence
      const lessonsRes = await request.get(
        `/api/lessons?songId=${createdSongId}&includeDemo=false`,
      );
      expect(lessonsRes.ok()).toBe(true);
      const lessonsData = (await lessonsRes.json()) as {
        lessons: Array<{
          lesson: {
            id: string;
            source: string;
            notes: Array<{
              id: string;
              string: number;
              fret: number;
              confidence: number;
              fingeringSource?: string;
            }>;
            sections: Array<{ id: string }>;
            cues: Array<{ text: string }>;
          };
        }>;
      };
      expect(lessonsData.lessons.length).toBeGreaterThanOrEqual(1);
      const generatedLesson = lessonsData.lessons[0]!.lesson;
      createdLessonIds.push(generatedLesson.id);
      expect(generatedLesson.source).toBe("local");
      expect(generatedLesson.notes.length).toBeGreaterThanOrEqual(3);
      expect(generatedLesson.sections.length).toBeGreaterThanOrEqual(1);
      expect(generatedLesson.cues.length).toBeGreaterThanOrEqual(1);
      for (const note of generatedLesson.notes) {
        expect(note.string).toBeGreaterThanOrEqual(1);
        expect(note.string).toBeLessThanOrEqual(6);
        expect(note.fret).toBeGreaterThanOrEqual(0);
        expect(note.fret).toBeLessThanOrEqual(24);
        expect(note.confidence).toBeGreaterThan(0);
        expect(["inferred", "uncertain"]).toContain(note.fingeringSource);
      }

      // 6. Verify direct server-side transcription API fallback (preferBrowserWorker: false)
      const apiTranscribeRes = await request.post(
        `/api/songs/${createdSongId}/transcribe`,
        {
          data: {
            source: "song_mix",
            preferBrowserWorker: false,
            title: "Server Fallback Transcription Test",
          },
        },
      );
      expect(apiTranscribeRes.status()).toBe(202);
      const apiJobPayload = (await apiTranscribeRes.json()) as {
        job: { jobId: string };
      };
      let jobStatus = "queued";
      let serverLessonId: string | null = null;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const pollRes = await request.get(
          `/api/jobs/${apiJobPayload.job.jobId}`,
        );
        const pollJson = (await pollRes.json()) as {
          job: {
            status: string;
            result?: { lesson?: { id: string; notes: unknown[] } };
          };
        };
        jobStatus = pollJson.job.status;
        if (jobStatus === "completed") {
          serverLessonId = pollJson.job.result?.lesson?.id ?? null;
          expect(
            pollJson.job.result?.lesson?.notes.length ?? 0,
          ).toBeGreaterThanOrEqual(3);
          break;
        }
        if (jobStatus === "failed") break;
        await page.waitForTimeout(150);
      }
      expect(jobStatus).toBe("completed");
      if (serverLessonId) createdLessonIds.push(serverLessonId);

      // 7. Reload page and verify generated lesson survives in SQLite
      await page.reload();
      await expect(page.getByTestId("lesson-studio-panel")).toBeVisible();
      await expect(page.getByTestId("lesson-selector")).toContainText(
        "m5 guitar etude",
      );

      expect(errors).toEqual([]);
    } finally {
      for (const lessonId of createdLessonIds) {
        await request.delete(`/api/lessons/${lessonId}`).catch(() => undefined);
      }
      if (createdSongId) {
        await request.delete(`/api/songs/${createdSongId}`).catch(() => undefined);
      }
    }
  });
});
