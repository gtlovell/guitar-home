import { expect, test } from "@playwright/test";

test.describe("Milestone 14: Video Practice & Fretboard Overlays (LOV-291 & LOV-294)", () => {
  test("captures single-camera fretboard video synced to DI take, streams with HTTP Range, tracks offline overlays with layer toggles & 50%–100% A/B loop review, and persists AI refinement across reload", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    let createdVideoId: string | null = null;
    let createdAttemptId: string | null = null;

    try {
      // 1. Navigate to Video Practice Studio via primary navigation rail
      await page.goto("/");
      const nav = page.getByRole("navigation", { name: "Primary" });
      await nav.getByRole("link", { name: "Video Practice" }).click();
      await expect(page).toHaveURL(/\/video$/);
      await expect(
        page.getByRole("heading", { level: 1, name: "Video Practice & Fretboard Overlays" }),
      ).toBeVisible();

      // 2. Start single-camera preview (Simulated Fretboard Cam uses real canvas.captureStream + MediaRecorder)
      await expect(page.getByTestId("video-camera-select")).toHaveValue("simulated");
      await page.getByTestId("start-camera-preview-btn").click();
      await expect(page.getByTestId("video-capture-status")).toContainText(
        "Single-camera preview active",
      );

      // 3. Record synchronized video + DI take via MediaRecorder
      await page.getByTestId("toggle-record-video-btn").click();
      await expect(page.getByTestId("video-recording-indicator")).toBeVisible();

      // Let MediaRecorder encode ~1.3s of animated fretboard frames
      await page.waitForTimeout(1300);

      // Stop & Save VideoRecording linked to Attempt
      await page.getByTestId("toggle-record-video-btn").click();
      await expect(page.getByTestId("video-review-player")).toBeVisible({
        timeout: 15000,
      });

      // Confirm persisted via API and verify HTTP 206 Range media streaming
      const listRes = await request.get("/api/videos");
      expect(listRes.ok()).toBe(true);
      const listData = (await listRes.json()) as {
        videos: Array<{ id: string; attempt_id: string; mediaUrl: string; audioUrl: string | null }>;
      };
      expect(listData.videos.length).toBeGreaterThan(0);
      const latestVideo = listData.videos[0]!;
      createdVideoId = latestVideo.id;
      createdAttemptId = latestVideo.attempt_id;
      expect(latestVideo.audioUrl).toBeTruthy();

      const rangeRes = await request.get(latestVideo.mediaUrl, {
        headers: { Range: "bytes=0-1023" },
      });
      expect(rangeRes.status()).toBe(206);
      expect(rangeRes.headers()["accept-ranges"]).toBe("bytes");

      // 4. Run offline MediaPipe/CV fretboard + hand + DI pitch/chord overlay analysis
      await page.getByTestId("analyze-video-overlays-btn").click();
      await expect(page.getByTestId("video-review-status")).toContainText(
        "Offline tracking complete",
        { timeout: 20000 },
      );

      // Verify canvas overlay stage and live HUD are populated
      await expect(page.getByTestId("video-overlay-canvas")).toBeVisible();
      await expect(page.getByTestId("video-overlay-live-hud")).toContainText("Chord:");
      await expect(page.getByTestId("video-overlay-live-hud")).toContainText("Hand: Fret");

      // 5. Verify individual toggles for every overlay layer (LOV-294 acceptance criteria)
      for (const layer of ["chord", "hand", "pitchTrace", "fretboard"] as const) {
        const toggle = page.getByTestId(`overlay-toggle-${layer}`);
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-pressed", "false");
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
      }

      // 6. Verify 50%–100% speed switching and A/B looping controls (LOV-291 acceptance criteria)
      await page.getByTestId("video-speed-50").click();
      await expect(page.getByTestId("video-speed-50")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByTestId("video-sync-telemetry")).toContainText("Speed: 50%");

      await page.getByTestId("video-speed-75").click();
      await expect(page.getByTestId("video-sync-telemetry")).toContainText("Speed: 75%");

      await page.getByTestId("video-loop-toggle").click();
      await expect(page.getByTestId("video-loop-toggle")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByTestId("video-sync-telemetry")).toContainText("Loop ");

      // Start synchronized playback briefly, then pause
      await page.getByTestId("video-review-play-btn").click();
      await expect(page.getByTestId("video-review-play-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.waitForTimeout(350);
      await page.getByTestId("video-review-play-btn").click();
      await expect(page.getByTestId("video-review-play-btn")).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      // 7. Run optional multimodal AI refinement via AIProvider and confirm persistence across reload
      await page.getByTestId("refine-video-overlays-ai-btn").click();
      await expect(page.getByTestId("video-ai-refinement-badge")).toBeVisible({
        timeout: 20000,
      });

      await page.reload();
      await expect(page.getByTestId("video-review-player")).toBeVisible({
        timeout: 10000,
      });
      await expect(page.getByTestId("video-ai-refinement-badge")).toBeVisible();

      // 8. Confirm AIUsage table in Settings logged the video_overlay call
      await page.goto("/settings");
      await expect(page.getByTestId("ai-usage-log-table")).toContainText(
        "video overlay",
      );

      expect(errors).toEqual([]);
    } finally {
      if (createdVideoId) {
        await request.delete(`/api/videos/${createdVideoId}`).catch(() => undefined);
      }
      if (createdAttemptId) {
        await request.delete(`/api/attempts/${createdAttemptId}`).catch(() => undefined);
      }
    }
  });
});
