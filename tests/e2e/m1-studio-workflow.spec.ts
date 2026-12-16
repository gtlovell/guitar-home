import { expect, test } from "@playwright/test";
import { encodeMonoWavPcm16 } from "../../src/core/audio/wav";

function createTestToneWavBuffer(durationSeconds = 4, sampleRate = 22050): Buffer {
  const frameCount = Math.round(durationSeconds * sampleRate);
  const samples = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const env = i < 200 ? i / 200 : i > frameCount - 200 ? (frameCount - i) / 200 : 1;
    samples[i] = Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.45 * env;
  }
  return Buffer.from(encodeMonoWavPcm16(samples, sampleRate));
}

test.describe("Milestone 1: Song Library, Playback Engine & Latency Calibration", () => {
  test("imports WAV & Suno tracks, persists markers & loops across reload, and exercises 60% speed & zoom (LOV-255, LOV-256)", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const createdSongIds: string[] = [];

    try {
      await page.goto("/songs");
      await expect(page.getByRole("heading", { level: 1, name: "Songs & Lessons" })).toBeVisible();

      // 1. Import a local WAV track
      const wavBuffer = createTestToneWavBuffer(6, 22050);
      await page.getByTestId("import-source-type").selectOption("file");
      await page.getByTestId("song-file-input").setInputFiles({
        name: "fusion-jam-e2e.wav",
        mimeType: "audio/wav",
        buffer: wavBuffer,
      });

      await expect(page.getByTestId("active-song-title")).toHaveText("fusion jam e2e");
      await expect(page.getByTestId("waveform-canvas")).toBeVisible();

      // Capture created song id from API for clean teardown
      const songsRes = await request.get("/api/songs");
      expect(songsRes.ok()).toBe(true);
      const songsJson = (await songsRes.json()) as {
        songs: Array<{ id: string; title: string; source_type: string }>;
      };
      const importedWav = songsJson.songs.find((s) => s.title === "fusion jam e2e");
      expect(importedWav).toBeDefined();
      expect(importedWav!.source_type).toBe("file");
      createdSongIds.push(importedWav!.id);

      // 2. Import a Suno-tagged track
      await page.getByTestId("import-source-type").selectOption("suno");
      await page.getByTestId("song-file-input").setInputFiles({
        name: "suno-groove-e2e.wav",
        mimeType: "audio/wav",
        buffer: wavBuffer,
      });
      await expect(page.getByTestId("active-song-title")).toHaveText("suno groove e2e");

      const songsAfterSuno = (await (await request.get("/api/songs")).json()) as {
        songs: Array<{ id: string; title: string; source_type: string }>;
      };
      const importedSuno = songsAfterSuno.songs.find((s) => s.title === "suno groove e2e");
      expect(importedSuno).toBeDefined();
      expect(importedSuno!.source_type).toBe("suno");
      createdSongIds.push(importedSuno!.id);

      // 3. Test waveform zoom in/out and 60% speed preset
      await page.getByTestId("waveform-zoom-in").click();
      await expect(page.getByTestId("waveform-zoom-level")).not.toHaveText("1.0x");
      await page.getByTestId("waveform-speed-60").click();
      await expect(page.getByTestId("transport-speed-value")).toHaveText("60%");

      // 4. Create, rename, select, persist across reload, and delete a Marker
      await page.getByTestId("new-marker-input").fill("Intro Riff");
      await page.getByTestId("create-marker-btn").click();
      await expect(page.getByTestId("markers-panel")).toContainText("Intro Riff");

      await page.getByRole("button", { name: "Rename marker Intro Riff" }).click();
      await page.getByTestId("edit-marker-input").fill("Solo A");
      await page.getByTestId("save-marker-rename").click();
      await expect(page.getByTestId("markers-panel")).toContainText("Solo A");

      // 5. Create, rename, select, persist across reload, and delete a Loop preset
      await page.getByTestId("new-loop-input").fill("Legato Phrase 60");
      await page.getByTestId("create-loop-btn").click();
      await expect(page.getByTestId("loops-panel")).toContainText("Legato Phrase 60");
      await expect(page.getByTestId("loops-panel")).toContainText("60%");

      // 6. Reload page and verify song, marker, and loop all survive in SQLite
      await page.reload();
      await expect(page.getByTestId("song-library-list")).toContainText("suno groove e2e");
      await expect(page.getByTestId("song-library-list")).toContainText("fusion jam e2e");
      await expect(page.getByTestId("markers-panel")).toContainText("Solo A");
      await expect(page.getByTestId("loops-panel")).toContainText("Legato Phrase 60");

      // Selecting saved loop activates loop mode and sets saved speed (60%)
      await page.getByTestId("loops-panel").getByText("Legato Phrase 60").click();
      await expect(page.getByTestId("transport-loop")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("transport-speed-value")).toHaveText("60%");

      // Delete marker and loop
      await page.getByRole("button", { name: "Delete marker Solo A" }).click();
      await expect(page.getByTestId("markers-panel")).toContainText("Named Markers (0)");
      await expect(page.getByRole("button", { name: "Delete marker Solo A" })).toHaveCount(0);
      await page.getByRole("button", { name: "Delete loop Legato Phrase 60" }).click();
      await expect(page.getByTestId("loops-panel")).toContainText("Saved Loops (0)");
      await expect(page.getByRole("button", { name: "Delete loop Legato Phrase 60" })).toHaveCount(0);

      // 7. Verify synchronized dry-DI take Attempt WAV persistence API
      const form = new FormData();
      form.append(
        "file",
        new Blob([new Uint8Array(wavBuffer)], { type: "audio/wav" }),
        "take-e2e.wav",
      );
      form.append("target_type", "song");
      form.append("target_id", importedSuno!.id);
      form.append("tempo", "108");
      form.append("speed", "0.6");
      form.append("start_offset_seconds", "1.5");
      form.append("calibrated_latency_ms", "12.4");

      const attemptRes = await request.post("/api/attempts", {
        multipart: {
          file: {
            name: "take-e2e.wav",
            mimeType: "audio/wav",
            buffer: wavBuffer,
          },
          target_type: "song",
          target_id: importedSuno!.id,
          tempo: "108",
          speed: "0.6",
          start_offset_seconds: "1.5",
          calibrated_latency_ms: "12.4",
        },
      });
      expect(attemptRes.status()).toBe(201);
      const attemptBody = (await attemptRes.json()) as {
        attempt: { id: string; calibratedLatencyMs: number };
      };
      expect(attemptBody.attempt.calibratedLatencyMs).toBe(12.4);

      const attemptAudioRes = await request.get(
        `/api/attempts/${attemptBody.attempt.id}/audio`,
      );
      expect(attemptAudioRes.ok()).toBe(true);
      expect(attemptAudioRes.headers()["cross-origin-resource-policy"]).toBe("same-origin");

      await request.delete(`/api/attempts/${attemptBody.attempt.id}`);

      expect(errors).toEqual([]);
    } finally {
      for (const id of createdSongIds) {
        await request.delete(`/api/songs/${id}`);
      }
    }
  });

  test("calibrates latency wizard and automatically reloads calibrated DeviceProfile across sessions (LOV-257)", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    let createdProfileId: string | null = null;

    try {
      await page.goto("/settings");
      await expect(page.getByRole("heading", { level: 1, name: "Audio & Settings" })).toBeVisible();

      // Verify Dry DI recommendation & AudioContext latency readouts are shown
      await expect(page.getByText("Why Guitar Home recommends a Dry DI signal")).toBeVisible();
      await expect(page.getByTestId("browser-audio-latency")).toBeVisible();

      // Select mono DI channel 2
      await page.getByTestId("di-channel-select").selectOption("2");

      // Run loopback pipeline verification calibration
      await page.getByTestId("calibration-mode-select").selectOption("simulated");
      await page.getByTestId("run-calibration-btn").click();
      await expect(page.getByTestId("calibration-result-badge")).toBeVisible();

      // Name & save calibrated DeviceProfile to SQLite
      await page.getByTestId("profile-device-name").fill("Scarlett 2i2 E2E DI");
      await page.getByTestId("save-device-profile-btn").click();

      await expect(page.getByTestId("saved-device-profiles")).toContainText("Scarlett 2i2 E2E DI");
      await expect(page.getByTestId("transport-device-badge")).toContainText("Scarlett 2i2 E2E DI");

      // Reload across sessions and verify calibrated DeviceProfile reloads automatically
      await page.reload();
      await expect(page.getByTestId("transport-device-badge")).toContainText("Scarlett 2i2 E2E DI");
      await expect(page.getByTestId("saved-device-profiles")).toContainText("Scarlett 2i2 E2E DI");

      const profilesRes = await request.get("/api/device-profiles");
      const profilesJson = (await profilesRes.json()) as {
        profiles: Array<{ id: string; input_device: string; channel: number }>;
      };
      const found = profilesJson.profiles.find(
        (p) => p.input_device === "Scarlett 2i2 E2E DI",
      );
      expect(found).toBeDefined();
      expect(found!.channel).toBe(2);
      createdProfileId = found!.id;

      expect(errors).toEqual([]);
    } finally {
      if (createdProfileId) {
        await request.delete(`/api/device-profiles/${createdProfileId}`);
      }
    }
  });

  test("detects Focusrite Scarlett Solo after mic permission grant and on hot-plug devicechange", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      let granted = false;
      let hotPlugged = false;
      const listeners = new Set<() => void>();

      const fakeMediaDevices = {
        getUserMedia: async () => {
          granted = true;
          return {
            getTracks: () => [{ stop: () => undefined }],
          };
        },
        enumerateDevices: async () => {
          if (!granted) {
            return [{ kind: "audioinput", deviceId: "", label: "", groupId: "" }];
          }
          const list = [
            {
              kind: "audioinput",
              deviceId: "default",
              label: "Default - MacBook Pro Microphone",
              groupId: "g-builtin",
            },
            {
              kind: "audioinput",
              deviceId: "builtin-mic",
              label: "MacBook Pro Microphone (Built-in)",
              groupId: "g-builtin",
            },
          ];
          if (hotPlugged) {
            list.push({
              kind: "audioinput",
              deviceId: "focusrite-scarlett-solo-id",
              label: "Scarlett Solo USB",
              groupId: "g-scarlett",
            });
          }
          return list;
        },
        addEventListener: (type: string, fn: () => void) => {
          if (type === "devicechange") listeners.add(fn);
        },
        removeEventListener: (type: string, fn: () => void) => {
          if (type === "devicechange") listeners.delete(fn);
        },
      };

      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: fakeMediaDevices,
      });

      (window as unknown as { __plugScarlettSolo?: () => void }).__plugScarlettSolo = () => {
        hotPlugged = true;
        for (const fn of listeners) fn();
      };
    });

    await page.goto("/settings");
    await expect(page.getByTestId("di-permission-prompt")).toBeVisible();

    // Grant mic access via Detect USB Interfaces
    await page.getByTestId("allow-mic-scan-btn").click();
    await expect(page.getByTestId("di-permission-prompt")).toHaveCount(0);

    // Simulate plugging in Focusrite Scarlett Solo -> devicechange auto-detects and selects it
    await page.evaluate(() => {
      (window as unknown as { __plugScarlettSolo?: () => void }).__plugScarlettSolo?.();
    });

    await expect(page.getByTestId("di-device-select")).toHaveValue(
      "focusrite-scarlett-solo-id",
    );
    await expect(page.getByTestId("di-device-select")).toContainText(
      "Scarlett Solo USB",
    );
  });
});
