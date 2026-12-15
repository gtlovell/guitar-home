import { expect, test } from "@playwright/test";
import { encodeMonoWavPcm16 } from "../../src/core/audio/wav";

function createRhythmic120BpmWav(durationSeconds = 6, sampleRate = 22050): Buffer {
  const frames = Math.round(durationSeconds * sampleRate);
  const samples = new Float32Array(frames);
  const beatInterval = 0.5; // 120 BPM

  for (let beat = 0; beat * beatInterval < durationSeconds; beat += 1) {
    const start = Math.round(beat * beatInterval * sampleRate);
    const clickLen = Math.min(Math.round(0.03 * sampleRate), frames - start);
    const isDownbeat = beat % 4 === 0;
    for (let k = 0; k < clickLen; k += 1) {
      const dt = k / sampleRate;
      const env = Math.exp(-dt * 115);
      const tone = isDownbeat
        ? 0.72 * Math.sin(2 * Math.PI * 90 * dt) +
          0.55 * Math.sin(2 * Math.PI * 1650 * dt)
        : 0.48 * Math.sin(2 * Math.PI * 950 * dt);
      samples[start + k] = (samples[start + k] ?? 0) + tone * env;
    }
  }

  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    const harmonic = 0.1 * Math.sin(2 * Math.PI * 440 * t);
    samples[i] = Math.max(-0.98, Math.min(0.98, (samples[i] ?? 0) + harmonic));
  }

  return Buffer.from(encodeMonoWavPcm16(samples, sampleRate));
}

test.describe("Milestone 3: Stem Separation, Beat Grid & Precision Metronome", () => {
  test("separates 6 aligned stems, detects TempoMap with bar-snapped loops, and exercises precision metronome (LOV-261, LOV-262, LOV-263)", async ({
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
      await page.goto("/songs");
      await expect(
        page.getByRole("heading", { level: 1, name: "Songs & Lessons" }),
      ).toBeVisible();

      // 1. Import a 120 BPM rhythmic WAV track
      const wavBuffer = createRhythmic120BpmWav(6, 22050);
      await page.getByTestId("song-file-input").setInputFiles({
        name: "m3-groove-120bpm.wav",
        mimeType: "audio/wav",
        buffer: wavBuffer,
      });

      await expect(page.getByTestId("active-song-title")).toHaveText(
        "m3 groove 120bpm",
      );

      const songsRes = await request.get("/api/songs");
      const songsData = (await songsRes.json()) as {
        songs: Array<{ id: string; title: string }>;
      };
      const imported = songsData.songs.find(
        (s) => s.title === "m3 groove 120bpm",
      );
      expect(imported).toBeDefined();
      createdSongId = imported!.id;

      // 2. Run 6-stem separation & verify sample-aligned 6-stem mixer controls
      await page.getByTestId("separate-stems-btn").click();
      await expect(page.getByTestId("stem-channel-guitar")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("stem-channel-bass")).toBeVisible();
      await expect(page.getByTestId("stem-channel-drums")).toBeVisible();
      await expect(page.getByTestId("stem-channel-vocals")).toBeVisible();
      await expect(page.getByTestId("stem-channel-piano")).toBeVisible();
      await expect(page.getByTestId("stem-channel-other")).toBeVisible();

      // Mute guitar preset & solo guitar preset
      await page.getByTestId("stem-preset-mute-guitar").click();
      await expect(page.getByTestId("stem-mute-guitar")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("stem-preset-solo-guitar").click();
      await expect(page.getByTestId("stem-solo-guitar")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Verify stems persist in SQLite via API
      const stemsRes = await request.get(`/api/songs/${createdSongId}/stems`);
      expect(stemsRes.ok()).toBe(true);
      const stemsJson = (await stemsRes.json()) as {
        stems: Array<{ id: string; kind: string }>;
      };
      expect(stemsJson.stems).toHaveLength(6);

      // 3. Run offline beat & downbeat tracking -> TempoMap
      await page.getByTestId("detect-beats-btn").click();
      await expect(page.getByTestId("tempo-map-summary")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("tempo-map-summary")).toContainText("4/4");
      await expect(page.getByTestId("waveform-snap-bars")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Apply manual meter override (3/4) and confirm TempoMap updates cleanly
      await page.getByTestId("tempo-map-timesig").selectOption("3/4");
      await expect(page.getByTestId("tempo-map-summary")).toContainText("3/4");

      // Switch back to 4/4 and save a bar-snapped loop
      await page.getByTestId("tempo-map-timesig").selectOption("4/4");
      await expect(page.getByTestId("tempo-map-summary")).toContainText("4/4");
      await page.getByTestId("new-loop-input").fill("Bar-Snapped Loop");
      await page.getByTestId("create-loop-btn").click();
      await expect(page.getByTestId("loops-panel")).toContainText(
        "Bar-Snapped Loop",
      );

      // Verify stems & TempoMap survive full page reload
      await page.reload();
      await page
        .getByTestId(`song-row-${createdSongId}`)
        .getByRole("button")
        .first()
        .click();
      await expect(page.getByTestId("active-song-title")).toHaveText(
        "m3 groove 120bpm",
      );
      await expect(page.getByTestId("stem-channel-guitar")).toBeVisible();
      await expect(page.getByTestId("tempo-map-summary")).toContainText("4/4");

      // 4. Open precision metronome popover in TransportBar and test subdivisions/accents/gap-click
      await page.getByTestId("transport-metronome-settings").click();
      await expect(page.getByTestId("metronome-popover-panel")).toBeVisible();
      await page.getByTestId("metronome-sub-shuffle").click();
      await expect(page.getByTestId("metronome-sub-shuffle")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("metronome-gap-toggle").click();
      await expect(page.getByTestId("metronome-gap-toggle")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("metronome-panel-toggle").click();
      await expect(page.getByTestId("transport-metronome")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("metronome-panel-toggle").click();
      await expect(page.getByTestId("transport-metronome")).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      // 5. Verify full MetronomePanel also renders on /drills
      await page.goto("/drills");
      await expect(page.getByTestId("metronome-panel")).toBeVisible();
      await page.getByTestId("metronome-sub-sixteenth").click();
      await expect(page.getByTestId("metronome-sub-sixteenth")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      expect(errors).toEqual([]);
    } finally {
      if (createdSongId) {
        await request.delete(`/api/songs/${createdSongId}`);
      }
    }
  });
});
