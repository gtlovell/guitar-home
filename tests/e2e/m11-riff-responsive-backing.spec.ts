import { expect, test } from "@playwright/test";

test.describe("Milestone 11: Riff-Responsive Backing Band & Stem Mix (LOV-283 & LOV-284)", () => {
  test("analyzes riff tempo/key/chords, generates & separates drums/bass stems, aligns 16-bar loop with fine nudge & mute/solo, regenerates style keeping riff intact, and supports Suno WAV upload", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const beforeRes = await request.get("/api/backing-tracks");
    expect(beforeRes.ok()).toBe(true);
    const beforeData = (await beforeRes.json()) as {
      backingTracks: Array<{ id: string }>;
    };
    const beforeIds = new Set(beforeData.backingTracks.map((t) => t.id));

    try {
      await page.goto("/improv");
      await expect(page.getByTestId("improv-mode-tablist")).toBeVisible();

      // Switch to M11 Riff Band tab
      await page.getByTestId("improv-mode-tab-riff-band").click();
      await expect(page.getByTestId("riff-band-panel")).toBeVisible();

      // =====================================================================
      // 1. LOV-283: Local Riff Analyzer (tempo, key, bar-by-bar chord outline)
      // =====================================================================
      await page.getByTestId("demo-riff-preset-select").selectOption("am_funk_104");
      await page.getByTestId("analyze-demo-riff-btn").click();

      await expect(page.getByTestId("riff-analysis-card")).toBeVisible();
      await expect(page.getByTestId("riff-analyzed-bpm")).toContainText("BPM");
      await expect(page.getByTestId("riff-analyzed-key")).toContainText("A ");
      await expect(page.getByTestId("riff-analyzed-chords")).toContainText("B1:");

      const riffAttemptId = (
        await page.getByTestId("riff-attempt-id-badge").innerText()
      ).trim();
      expect(riffAttemptId).toMatch(/^attempt-riff-/);

      // =====================================================================
      // 2. LOV-283 + LOV-284: Generate Band, Separate Stems, Align 16-Bar Loop
      // =====================================================================
      await page.getByTestId("backing-loop-bars-select").selectOption("16");
      await page
        .getByTestId("backing-style-prompt-input")
        .fill("tight funk pocket, crisp ghost-note snare, slap bass");
      await page.getByTestId("generate-backing-band-btn").click();

      await expect(page.getByTestId("jam-mixer-section")).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("jam-mixer-subtitle")).toContainText(
        "Stripped: guitar, vocals",
      );
      await expect(page.getByTestId("alignment-max-drift")).toContainText("ms");
      await expect(
        page.getByTestId("backing-track-persisted-badge"),
      ).toContainText("Saved · btrack-riff-");

      // All 4 multi-track jam mixer channels render with Mute & Solo controls
      for (const ch of ["riff", "drums", "bass", "keys"]) {
        await expect(page.getByTestId(`jam-channel-${ch}`)).toBeVisible();
      }

      // Toggle Mute on Original Riff & Solo on Drums
      await page.getByTestId("jam-mute-riff").click();
      await expect(page.getByTestId("jam-mute-riff")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.getByTestId("jam-solo-drums").click();
      await expect(page.getByTestId("jam-solo-drums")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Adjust Fine Nudge (±ms) control (+5 ms then +1 ms -> +6 ms)
      await page.getByTestId("nudge-step-plus-5").click();
      await page.getByTestId("nudge-step-plus-1").click();
      await expect(page.getByTestId("backing-nudge-value")).toHaveText("+6 ms");

      // Adjust bar-snapped A/B loop bounds
      await page.getByTestId("jam-loop-start-bar").fill("1");
      await page.getByTestId("jam-loop-end-bar").fill("8");
      await expect(page.getByTestId("jam-loop-toggle-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Verify mixdown WAV export endpoint responds with valid RIFF/WAVE bytes
      const exportHref = await page
        .getByTestId("jam-export-mixdown-link")
        .getAttribute("href");
      expect(exportHref).toContain("/api/backing-tracks/");
      const mixdownRes = await request.get(exportHref!);
      expect(mixdownRes.ok()).toBe(true);
      const mixdownBuf = await mixdownRes.body();
      expect(mixdownBuf.subarray(0, 4).toString("ascii")).toBe("RIFF");

      // =====================================================================
      // 3. LOV-283: Regenerate with a new style prompt while keeping original riff intact
      // =====================================================================
      await page
        .getByTestId("backing-style-preset-select")
        .selectOption("smooth_fusion");
      await page
        .getByTestId("backing-style-prompt-input")
        .fill("smooth fusion groove, lyrical bass, warm Rhodes");
      await page.getByTestId("backing-loop-bars-select").selectOption("4");
      await page.getByTestId("regenerate-backing-keep-riff-btn").click();

      await expect(page.getByTestId("jam-mixer-subtitle")).toContainText(
        "Local Band Synth",
        { timeout: 20_000 },
      );
      // Confirm the original riff attempt ID stayed identical across regeneration
      await expect(page.getByTestId("riff-attempt-id-badge")).toHaveText(
        riffAttemptId,
      );
      await expect(page.getByTestId("jam-mixer-section")).toContainText(
        "4-Bar Loop",
      );

      // Grab the 4-bar mixdown WAV to simulate a manual Suno export upload
      const fourBarHref = await page
        .getByTestId("jam-export-mixdown-link")
        .getAttribute("href");
      const fourBarRes = await request.get(fourBarHref!);
      expect(fourBarRes.ok()).toBe(true);
      const fourBarWav = await fourBarRes.body();

      // =====================================================================
      // 4. LOV-283: Resilient Manual Suno Export Upload Workflow
      // =====================================================================
      await page.getByTestId("backing-provider-option-suno_upload").click();
      await expect(page.getByTestId("suno-upload-section")).toBeVisible();
      await expect(page.getByTestId("suno-generated-prompt")).toContainText(
        "NO lead guitar",
      );

      // Upload the valid stereo WAV as a simulated Suno export
      await page.getByTestId("suno-backing-file-input").setInputFiles({
        name: "suno-funk-export.wav",
        mimeType: "audio/wav",
        buffer: fourBarWav,
      });
      await expect(page.getByTestId("suno-selected-filename")).toContainText(
        "suno-funk-export.wav",
      );

      await page.getByTestId("generate-backing-band-btn").click();
      await expect(page.getByTestId("jam-mixer-subtitle")).toContainText(
        "Suno Export Upload",
        { timeout: 20_000 },
      );

      // Verify SQLite persistence via API: source = "generated" & linked riff_attempt_id
      const afterRes = await request.get("/api/backing-tracks");
      expect(afterRes.ok()).toBe(true);
      const afterData = (await afterRes.json()) as {
        backingTracks: Array<{
          id: string;
          source: string;
          riff_attempt_id: string | null;
          meta: { providerId: string };
        }>;
      };
      const createdTracks = afterData.backingTracks.filter(
        (t) => !beforeIds.has(t.id),
      );
      expect(createdTracks.length).toBeGreaterThanOrEqual(2);
      expect(
        createdTracks.every(
          (t) => t.source === "generated" && t.riff_attempt_id === riffAttemptId,
        ),
      ).toBe(true);
      expect(
        createdTracks.some((t) => t.meta.providerId === "suno_upload"),
      ).toBe(true);

      expect(errors).toEqual([]);
    } finally {
      // Clean up test backing tracks created during E2E run
      const finalRes = await request.get("/api/backing-tracks");
      if (finalRes.ok()) {
        const finalData = (await finalRes.json()) as {
          backingTracks: Array<{ id: string }>;
        };
        for (const t of finalData.backingTracks) {
          if (!beforeIds.has(t.id)) {
            await request.delete(`/api/backing-tracks/${t.id}`);
          }
        }
      }
    }
  });
});
