import path from "node:path";
import { expect, test } from "@playwright/test";

test.describe("Milestone 2: Real-Time & Offline Detection Core", () => {
  test("verifies Live Tuner, Pick-Attack indicator, and Noise-Gate Calibration persistence in Audio & Settings (LOV-258)", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    // Save current noise gate setting to restore cleanly afterward
    const prevSettingsRes = await request.get("/api/audio-settings");
    expect(prevSettingsRes.ok()).toBe(true);
    const prevSettings = (await prevSettingsRes.json()) as {
      settings: { noiseGateDb: number };
    };

    try {
      // Verify bundled AudioWorklet & Web Worker scripts are served under COEP isolation
      const workletRes = await request.get("/worklets/di-detection-processor.js");
      expect(workletRes.ok()).toBe(true);
      expect(await workletRes.text()).toContain("guitar-home-di-detection");

      const workerRes = await request.get("/workers/take-analyzer.worker.js");
      expect(workerRes.ok()).toBe(true);

      await page.goto("/settings");
      await expect(page.getByTestId("live-tuner-panel")).toBeVisible();
      await expect(page.getByTestId("noise-gate-calibration")).toBeVisible();

      // Verify MPM pitch & pick-attack onset kernel via E2 and E4 string health checks
      await page.getByTestId("tuner-test-E2").click();
      await expect(page.getByTestId("tuner-note-name")).toHaveText("E2");
      await expect(page.getByTestId("pick-attack-count")).toHaveText("1");
      await expect(page.getByTestId("transport-live-pitch")).toContainText("E2");

      await page.getByTestId("tuner-test-E4").click();
      await expect(page.getByTestId("tuner-note-name")).toHaveText("E4");
      await expect(page.getByTestId("pick-attack-count")).toHaveText("2");

      // Run ambient pickup-floor noise-gate calibration and verify persistence across reload
      await page.getByTestId("calibrate-noise-gate-btn").click();
      await expect(page.getByTestId("noise-gate-result")).toBeVisible();

      const calibratedText = await page.getByTestId("noise-gate-value").innerText();
      expect(calibratedText).toMatch(/-\d+\.\d dBFS/);

      await page.reload();
      await expect(page.getByTestId("noise-gate-value")).toHaveText(calibratedText);

      expect(errors).toEqual([]);
    } finally {
      await request.patch("/api/audio-settings", {
        data: { noiseGateDb: prevSettings.settings.noiseGateDb },
      });
    }
  });

  test("runs offline bend, vibrato, legato, and WAV take analysis inside the Web Worker on /drills (LOV-259, LOV-260)", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.goto("/drills");
    await expect(page.getByRole("heading", { level: 1, name: "Drills" })).toBeVisible();
    await expect(page.getByTestId("offline-take-analyzer")).toBeVisible();

    // 1. Whole-step bend preset in Web Worker
    await page.getByTestId("analyzer-preset-bend").click();
    await expect(page.getByTestId("take-analysis-results")).toBeVisible();
    await expect(page.getByTestId("analysis-runtime-badge")).toContainText("web-worker");
    await expect(page.getByTestId("analysis-bends-card")).toContainText("Bends (1)");
    await expect(page.getByTestId("analysis-bends-card")).toContainText("+2 st");

    // 2. 5.5 Hz singing vibrato preset
    await page.getByTestId("analyzer-preset-vibrato").click();
    await expect(page.getByTestId("analysis-vibrato-card")).toContainText("Vibrato (1)");
    await expect(page.getByTestId("analysis-vibrato-card")).toContainText("Hz");

    // 3. Hammer-on / pull-off legato preset
    await page.getByTestId("analyzer-preset-legato").click();
    await expect(page.getByTestId("analysis-legato-card")).toContainText("2 HO");
    await expect(page.getByTestId("analysis-legato-card")).toContainText("3 PO");

    // 4. Upload checked-in funk 16th-note WAV fixture directly into the Web Worker analyzer
    const funkFixturePath = path.join(
      process.cwd(),
      "tests/fixtures/audio/funk-16th-rhythm.wav",
    );
    await page.getByTestId("analyzer-wav-upload").setInputFiles(funkFixturePath);
    await expect(page.getByTestId("take-analysis-results")).toContainText("10 pick onsets");

    expect(errors).toEqual([]);
  });
});
