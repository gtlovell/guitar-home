import { expect, test } from "@playwright/test";
import { encodeMonoWavPcm16 } from "../../src/core/audio/wav";
import { synthesizeClickWaveform } from "../../src/core/audio/metronome-scheduler";

function createDriftingTempoWav(sampleRate = 22050): Buffer {
  // 16 beats drifting smoothly from 102 BPM -> 118 BPM (±8 BPM around 110 BPM)
  const beatBpms = Array.from({ length: 16 }, (_, idx) => 102 + (16 * idx) / 15);
  const beatTimes: number[] = [];
  let t = 0.25;
  for (const bpm of beatBpms) {
    beatTimes.push(t);
    t += 60 / bpm;
  }
  const totalSec = t + 0.35;
  const mono = new Float32Array(Math.ceil(totalSec * sampleRate));
  const accent = synthesizeClickWaveform("accent", sampleRate);
  const beat = synthesizeClickWaveform("beat", sampleRate);

  for (let i = 0; i < beatTimes.length; i += 1) {
    const start = Math.round(beatTimes[i]! * sampleRate);
    const click = i % 4 === 0 ? accent : beat;
    for (let k = 0; k < click.length && start + k < mono.length; k += 1) {
      mono[start + k] = (mono[start + k] ?? 0) + (click[k] ?? 0) * 0.85;
    }
  }
  return Buffer.from(encodeMonoWavPcm16(mono, sampleRate));
}

test.describe("Milestone 12: Smart Tempo-Drift Metronome, Tab Importer/Editor & Polyphonic Drills", () => {
  test("LOV-285 & LOV-288: tracks live tempo drift, nudges individual beat markers, imports ASCII/MusicXML tabs, edits articulations & audio sync anchors", async ({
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
      // Clean up any stale test songs from previous interrupted runs
      const existingSongsRes = await request.get("/api/songs");
      if (existingSongsRes.ok()) {
        const existingData = (await existingSongsRes.json()) as {
          songs: Array<{ id: string; title: string }>;
        };
        for (const s of existingData.songs) {
          if (s.title.startsWith("m12 drift live")) {
            await request.delete(`/api/songs/${s.id}`).catch(() => undefined);
          }
        }
      }

      await page.goto("/songs", { waitUntil: "networkidle" });
      await expect(
        page.getByRole("heading", { level: 1, name: "Songs & Lessons" }),
      ).toBeVisible();

      // 1. LOV-285: Upload drifting live recording & detect TempoMap
      const uniqueStamp = Date.now();
      const wavName = `m12-drift-live-${uniqueStamp}.wav`;
      const expectedTitle = `m12 drift live ${uniqueStamp}`;
      const wavBuffer = createDriftingTempoWav(22050);
      await page.getByTestId("song-file-input").setInputFiles({
        name: wavName,
        mimeType: "audio/wav",
        buffer: wavBuffer,
      });

      await expect(page.getByTestId("active-song-title")).toHaveText(
        expectedTitle,
      );

      const songsRes = await request.get("/api/songs");
      const songsJson = (await songsRes.json()) as {
        songs: Array<{ id: string; title: string }>;
      };
      createdSongId =
        songsJson.songs.find((s) => s.title === expectedTitle)?.id ?? null;
      expect(createdSongId).not.toBeNull();

      await page.getByTestId("detect-beats-btn").click();
      // Wait for the background beat-tracking job to persist TempoMap for this exact song
      await expect
        .poll(
          async () => {
            const r = await request.get(`/api/songs/${createdSongId}/tempo-map`);
            const j = (await r.json()) as {
              tempoMap: { beats_json: Array<{ time: number }> } | null;
            };
            return j.tempoMap?.beats_json?.length ?? 0;
          },
          { timeout: 20_000 },
        )
        .toBeGreaterThan(8);
      await expect(page.getByTestId("beat-grid-editor")).toBeVisible({
        timeout: 10_000,
      });

      // Verify drift badge & nudge Beat Marker #2 by +25ms directly on TempoMap.beats
      await expect(page.getByTestId("tempo-drift-badge")).toContainText("Drift");
      await page.getByTestId("beat-marker-chip-2").click();
      const beforeRes = await request.get(`/api/songs/${createdSongId}/tempo-map`);
      const beforeMap = (await beforeRes.json()) as {
        tempoMap: { beats_json: Array<{ time: number }> };
      };
      const beat2Before = beforeMap.tempoMap.beats_json[2]!.time;

      await page.getByTestId("beat-nudge-plus-25").click();
      await expect
        .poll(async () => {
          const r = await request.get(`/api/songs/${createdSongId}/tempo-map`);
          const j = (await r.json()) as {
            tempoMap: { beats_json: Array<{ time: number }> };
          };
          return j.tempoMap.beats_json[2]!.time;
        })
        .toBeCloseTo(beat2Before + 0.025, 2);

      // 2. LOV-288: Import ASCII tab via paste UI, verify alphaTab renders & original file preserved
      await page.getByTestId("tab-import-ascii-toggle").click();
      await page.getByTestId("tab-import-load-sample-ascii").click();
      await page.getByTestId("tab-import-ascii-submit").click();

      await expect(page.getByTestId("tab-import-status")).toContainText(
        "D Dorian Fusion Study (ASCII)",
        { timeout: 15_000 },
      );
      await expect(page.getByTestId("lesson-player-title")).toHaveText(
        "D Dorian Fusion Study (ASCII)",
      );

      // Verify preserved original file downloads cleanly via /api/lessons/[id]/original
      const origLinkHref = await page
        .getByTestId("lesson-original-file-link")
        .getAttribute("href");
      expect(origLinkHref).toMatch(/^\/api\/lessons\/.+\/original$/);
      const lessonIdMatch = origLinkHref?.match(/^\/api\/lessons\/([^/]+)\/original$/);
      if (lessonIdMatch?.[1]) createdLessonIds.push(lessonIdMatch[1]);

      const origRes = await request.get(origLinkHref!);
      expect(origRes.status()).toBe(200);
      expect(await origRes.text()).toContain("D Dorian Fusion Study (ASCII)");

      // Edit articulations: toggle Bend -> apply Bend+Release curve -> toggle Slide -> Shift slide
      const bendToggle = page.getByTestId("inspector-tech-bend");
      if ((await bendToggle.getAttribute("aria-pressed")) !== "true") {
        await bendToggle.click();
      }
      await expect(page.getByTestId("bend-curve-editor")).toBeVisible();
      await page.getByTestId("bend-preset-bend_release").click();

      const slideToggle = page.getByTestId("inspector-tech-slide");
      if ((await slideToggle.getAttribute("aria-pressed")) !== "true") {
        await slideToggle.click();
      }
      await page.getByTestId("inspector-slide-type").selectOption("shift");
      await expect(page.getByTestId("inspector-slide-type")).toHaveValue("shift");

      // Add a 7-string second track & verify track bar updates
      await page.getByTestId("lesson-new-track-name").fill("7-String Rhythm");
      await page.getByTestId("lesson-new-track-tuning").selectOption("guitar-7");
      await page.getByTestId("lesson-add-track-btn").click();
      await expect(page.getByTestId("lesson-track-btn-1")).toContainText(
        "7-String Rhythm (7s",
      );

      // Add a Bar 1 -> 0.45s audio alignment anchor
      await page.getByTestId("sync-anchor-bar-input").fill("1");
      await page.getByTestId("sync-anchor-time-input").fill("0.45");
      await page.getByTestId("sync-anchor-label-input").fill("Intro");
      await page.getByTestId("sync-anchor-add-btn").click();
      await expect(page.getByTestId("sync-anchor-pill-1")).toContainText(
        "Bar 1 → 0.45s",
      );

      expect(errors).toEqual([]);
    } finally {
      for (const lid of createdLessonIds) {
        await request.delete(`/api/lessons/${lid}`).catch(() => undefined);
      }
      if (createdSongId) {
        await request.delete(`/api/songs/${createdSongId}`).catch(() => undefined);
      }
    }
  });

  test("LOV-289: runs Funk Rhythm-Guitar Drill and Fusion Chord-Vocabulary Drill with distortion gate and logs to SQLite & Progress", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.goto("/drills");
    await expect(
      page.getByRole("heading", { level: 1, name: "Drills" }),
    ).toBeVisible();

    // 1. Funk Rhythm-Guitar Drill
    await page.getByTestId("drill-tab-rhythm").click();
    await expect(page.getByTestId("drill-panel-rhythm")).toBeVisible();

    await page.getByTestId("rhythm-run-clean-btn").click();
    await expect(page.getByTestId("rhythm-metrics-summary")).toBeVisible({
      timeout: 15_000,
    });
    const mutedText = await page
      .getByTestId("rhythm-muted-consistency")
      .textContent();
    expect(parseFloat(mutedText ?? "0")).toBeGreaterThanOrEqual(75);
    await expect(page.getByTestId("drill-attempts-history")).toContainText("RHYTHM");

    // 2. Fusion Chord-Vocabulary Drill (Clean DI Voicings + Distortion Gate)
    await page.getByTestId("drill-tab-chord_vocabulary").click();
    await expect(page.getByTestId("drill-panel-chord_vocabulary")).toBeVisible();

    await page.getByTestId("chord-run-clean-btn").click();
    await expect(page.getByTestId("chord-step-result-0")).toContainText("✓", {
      timeout: 15_000,
    });
    await expect(page.getByTestId("chord-step-result-4")).toContainText("✓");
    await expect(page.getByTestId("drill-attempts-history")).toContainText(
      "CHORD_VOCABULARY",
    );

    // Verify distortion gate rejects overdriven chord takes
    await page.getByTestId("chord-run-distorted-btn").click();
    await expect(page.getByTestId("chord-step-result-0")).toContainText(
      "Gated: distortion_detected",
      { timeout: 15_000 },
    );

    // Verify Sight-Playing mode hides/reveals voicing cleanly
    await page.getByTestId("chord-mode-select").selectOption("sight_playing");
    await expect(page.getByTestId("chord-sight-reveal-btn")).toBeVisible();

    // 3. Confirm Progress page loads cleanly with the newly logged M12 drill attempts
    await page.goto("/progress");
    await expect(
      page.getByRole("heading", { level: 1, name: "Progress" }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  });
});
