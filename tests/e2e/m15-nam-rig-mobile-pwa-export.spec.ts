import fs from "node:fs";
import { expect, test } from "@playwright/test";
import {
  BUILTIN_NAM_PRESETS,
  GlessonDocumentSchema,
  encodeMonoWavPcm16,
  generateCabinetIrSamples,
} from "../../src/core";

test.describe("Milestone 15: Neural Amp Rig (NAM), Mobile Companion PWA & .glesson / PDF Export (LOV-292 & LOV-293)", () => {
  test("configures optional lazy-loaded NAM Amp & Cab IR rig with custom uploads, bypass, alphaTab routing, and zero default CPU overhead", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    // Ensure clean default lazy/disabled state before test
    await request.delete("/api/nam-rig");

    try {
      await page.goto("/settings");
      await expect(page.getByTestId("nam-rig-panel")).toBeVisible();

      // 1. Verify strictly optional lazy-loaded default state (0% CPU, worklet unloaded)
      await expect(page.getByTestId("nam-rig-state-badge")).toContainText("Off");
      await expect(page.getByTestId("nam-worklet-telemetry")).toContainText(
        "Worklet Unloaded",
      );
      await expect(page.getByTestId("nam-signal-flow-banner")).toContainText(
        "Pre-Amp Dry Tap Locked",
      );

      // 2. Enable NAM Rig -> lazily loads AudioWorklet + ConvolverNode
      await page.getByTestId("nam-enable-toggle").click();
      await expect(page.getByTestId("nam-rig-state-badge")).toContainText(
        "Active · NAM + Cab IR",
      );
      await expect(page.getByTestId("nam-worklet-telemetry")).toContainText(
        "Worklet Loaded",
        { timeout: 10000 },
      );

      // 3. Switch amp capture & cab IR presets
      await page.getByTestId("nam-capture-select").selectOption("nam-modern-lead");
      await expect(page.getByTestId("nam-capture-meta")).toContainText(
        "Modern Fusion Lead",
      );
      await page.getByTestId("nam-cab-select").selectOption("cab-4x12-v30");

      // 4. Upload a custom .nam JSON capture and a custom .wav Cabinet IR
      const customNamPayload = {
        ...BUILTIN_NAM_PRESETS[0]!.model,
        metadata: {
          ...BUILTIN_NAM_PRESETS[0]!.model.metadata,
          name: "E2E Custom Boutique Head",
        },
      };
      await page.getByTestId("nam-file-input").setInputFiles({
        name: "e2e-boutique-head.nam",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(customNamPayload), "utf8"),
      });
      await expect(page.getByTestId("nam-rig-status")).toContainText(
        "E2E Custom Boutique Head",
      );

      const customIrSamples = generateCabinetIrSamples("cab-2x12-alnico", 48000);
      const customIrWav = encodeMonoWavPcm16(customIrSamples, 48000);
      await page.getByTestId("cab-ir-file-input").setInputFiles({
        name: "e2e-studio-2x12.wav",
        mimeType: "audio/wav",
        buffer: Buffer.from(customIrWav),
      });
      await expect(page.getByTestId("nam-rig-status")).toContainText(
        "e2e-studio-2x12.wav",
      );

      // 5. Verify Hardware Bypass mode toggles cleanly
      await page.getByTestId("nam-bypass-toggle").click();
      await expect(page.getByTestId("nam-rig-state-badge")).toContainText(
        "Bypassed (Hardware Amp)",
      );
      await page.getByTestId("nam-bypass-toggle").click();
      await expect(page.getByTestId("nam-rig-state-badge")).toContainText(
        "Active · NAM + Cab IR",
      );

      // 6. Enable alphaTab preview routing (wait for save confirmation) and audition riff through the rig
      await page.getByTestId("nam-route-tabsynth-toggle").check();
      await expect(page.getByTestId("nam-rig-status")).toContainText(
        "alphaTab preview playback will now route through",
      );
      await page.getByTestId("nam-audition-btn").click();
      await expect(page.getByTestId("nam-rig-status")).toContainText(
        "Auditioned dry-DI test lick through",
      );

      // 7. Verify persistence across page reload and alphaTab NAM toggle on /songs
      await page.reload();
      await expect(page.getByTestId("nam-rig-state-badge")).toContainText(
        "Active · NAM + Cab IR",
      );

      await page.goto("/songs");
      await expect(page.getByTestId("lesson-nam-rig-toggle")).toBeVisible({
        timeout: 15000,
      });
      await expect(page.getByTestId("lesson-nam-rig-toggle")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      expect(errors).toEqual([]);
    } finally {
      // Restore default zero-overhead disabled NAM rig state
      await request.delete("/api/nam-rig").catch(() => undefined);
    }
  });

  test("exports validated .glesson JSON and printable vector PDF tab, serves installable PWA manifest & SW, and renders clean mobile companion views on phone viewport", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    // 1. Verify installable PWA manifest, PNG icons, and Service Worker endpoints
    const manifestRes = await request.get("/manifest.webmanifest");
    expect(manifestRes.ok()).toBe(true);
    const manifestJson = (await manifestRes.json()) as {
      display: string;
      start_url: string;
      short_name: string;
      icons: Array<{ src: string; type: string }>;
    };
    expect(manifestJson.display).toBe("standalone");
    expect(manifestJson.start_url).toBe("/mobile");
    expect(manifestJson.short_name).toBe("Guitar Home");
    expect(manifestJson.icons.length).toBeGreaterThanOrEqual(3);

    for (const icon of manifestJson.icons) {
      const iconRes = await request.get(icon.src);
      expect(iconRes.ok()).toBe(true);
      expect(iconRes.headers()["content-type"]).toContain("image/png");
    }

    const swRes = await request.get("/sw.js");
    expect(swRes.ok()).toBe(true);
    expect(await swRes.text()).toContain("guitar-home-pwa-v1");

    // 2. Verify one-click .glesson JSON export & printable PDF tab export from Lesson Player
    await page.goto("/songs");
    await expect(page.getByTestId("alphatab-lesson-player")).toBeVisible({
      timeout: 15000,
    });

    const [glessonDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("lesson-export-glesson-btn").click(),
    ]);
    expect(glessonDownload.suggestedFilename()).toMatch(/\.glesson$/);
    const glessonPath = await glessonDownload.path();
    expect(glessonPath).toBeTruthy();
    const glessonRaw = JSON.parse(fs.readFileSync(glessonPath!, "utf8")) as unknown;
    const glessonValidation = GlessonDocumentSchema.safeParse(glessonRaw);
    expect(glessonValidation.success).toBe(true);

    const [pdfDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("lesson-export-pdf-btn").click(),
    ]);
    expect(pdfDownload.suggestedFilename()).toMatch(/-tab\.pdf$/);
    const pdfPath = await pdfDownload.path();
    expect(pdfPath).toBeTruthy();
    const pdfBytes = fs.readFileSync(pdfPath!);
    const pdfText = pdfBytes.toString("latin1");
    expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdfText).toContain("Bar 1");

    // Also verify server export API for both formats
    const lessonsListRes = await request.get("/api/lessons?includeDemo=true");
    const lessonsData = (await lessonsListRes.json()) as {
      lessons: Array<{ lesson: { id: string; title: string } }>;
    };
    const firstLessonId = lessonsData.lessons[0]!.lesson.id;

    const apiGlessonRes = await request.get(
      `/api/lessons/${firstLessonId}/export?format=glesson`,
    );
    expect(apiGlessonRes.ok()).toBe(true);
    expect(GlessonDocumentSchema.safeParse(await apiGlessonRes.json()).success).toBe(
      true,
    );

    const apiPdfRes = await request.get(
      `/api/lessons/${firstLessonId}/export?format=pdf`,
    );
    expect(apiPdfRes.ok()).toBe(true);
    expect(apiPdfRes.headers()["content-type"]).toContain("application/pdf");
    const apiPdfBuf = await apiPdfRes.body();
    expect(apiPdfBuf.toString("latin1").startsWith("%PDF-1.4\n")).toBe(true);

    // 3. Verify responsive Mobile Companion PWA layout on phone viewport (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/mobile");
    await expect(page.getByTestId("mobile-companion-root")).toBeVisible();
    await expect(page.getByTestId("mobile-panel-today")).toBeVisible();

    // Check zero horizontal overflow on phone viewport
    const overflowToday = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflowToday).toBeLessThanOrEqual(1);

    // Switch through Progress, Lessons, and Phrases companion views
    await page.getByTestId("mobile-tab-progress").click();
    await expect(page.getByTestId("mobile-panel-progress")).toBeVisible();
    await expect(page.getByTestId("mobile-progress-trends")).toBeVisible();
    await expect(page.getByTestId("mobile-skill-balance")).toBeVisible();

    await page.getByTestId("mobile-tab-lessons").click();
    await expect(page.getByTestId("mobile-panel-lessons")).toBeVisible();
    await expect(page.getByTestId("mobile-export-glesson-btn")).toBeVisible();
    await expect(page.getByTestId("mobile-export-pdf-btn")).toBeVisible();

    await page.getByTestId("mobile-tab-phrases").click();
    await expect(page.getByTestId("mobile-panel-phrases")).toBeVisible();

    const overflowPhrases = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflowPhrases).toBeLessThanOrEqual(1);

    expect(errors).toEqual([]);
  });
});
