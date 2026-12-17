import { describe, expect, it } from "vitest";
import {
  DEFAULT_FRETBOARD_QUAD,
  GuitarHomeRepository,
  analyzeDiTake,
  buildFretboardGeometryFromQuad,
  buildOfflineVideoOverlayData,
  clampVideoPlaybackSpeed,
  computeAudioTimeFromVideoTime,
  computeExpectedVideoTime,
  computeLoopWrappedTime,
  detectFretboardFromLumaFrame,
  estimateVideoOverlayRefinementCost,
  evaluateVideoAudioDrift,
  mapMediaPipeLandmarksToFingers,
  parseVideoOverlayData,
  projectPointToStringFret,
  projectStringFretToPoint,
  runMigrations,
  sampleOverlayStateAtTime,
  synthesizeGuitarDiClip,
  synthesizeHandLandmarksAroundFingers,
  type FretboardQuad,
  type VideoSyncMetadata,
} from "@/core";
import { refineVideoOverlaysWithAI } from "@/server/ai/video-overlay-refinement";
import {
  createSqliteAdapter,
  type ServerStorageContext,
} from "@/server/storage/sqlite-adapter";

async function createInMemoryStorage(): Promise<ServerStorageContext> {
  const adapter = await createSqliteAdapter();
  const migrations = runMigrations(adapter);
  return {
    adapter,
    repository: new GuitarHomeRepository(adapter),
    migrations,
    dbPath: ":memory:",
  };
}

function makeSyntheticFretboardLuma(
  width: number,
  height: number,
  topFrac: number,
  botFrac: number,
): Uint8Array {
  const luma = new Uint8Array(width * height);
  const topY = Math.round(topFrac * height);
  const botY = Math.round(botFrac * height);
  const leftX = Math.round(0.08 * width);
  const rightX = Math.round(0.92 * width);

  // Dark background (20), brighter fretboard wood (110), bright neck binding edges (230)
  luma.fill(20);
  for (let y = topY; y <= botY; y += 1) {
    for (let x = leftX; x <= rightX; x += 1) {
      luma[y * width + x] = 105;
    }
  }
  for (let x = leftX; x <= rightX; x += 1) {
    luma[topY * width + x] = 235;
    luma[botY * width + x] = 235;
  }

  // Draw metallic fret wires using equal-temperament spacing
  const geom = buildFretboardGeometryFromQuad({
    nutTop: { x: 0.08, y: topFrac },
    nutBottom: { x: 0.08, y: botFrac },
    bridgeTop: { x: 0.92, y: topFrac },
    bridgeBottom: { x: 0.92, y: botFrac },
  });
  for (const fl of geom.fretLines) {
    const fx = Math.round(fl.topX * width);
    for (let y = topY + 1; y < botY; y += 1) {
      if (fx >= 0 && fx < width) {
        luma[y * width + fx] = 225;
      }
    }
  }

  // Draw bright pearl inlay markers along neck centerline
  const midY = Math.round(0.5 * (topY + botY));
  for (const marker of geom.inlayMarkers) {
    const mx = Math.round(marker.x * width);
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        const px = mx + dx;
        const py = midY + dy;
        if (px >= 0 && px < width && py >= 0 && py < height) {
          luma[py * width + px] = 248;
        }
      }
    }
  }

  return luma;
}

describe("Milestone 14: Video Practice & Fretboard Overlays (LOV-291 & LOV-294)", () => {
  describe("LOV-291: Video/Audio Clock Sync, 50%–100% Speed & A/B Loop Alignment", () => {
    const sync: VideoSyncMetadata = {
      durationSeconds: 10,
      fps: 30,
      width: 1280,
      height: 720,
      mimeType: "video/webm",
      audioStartOffsetSeconds: 4.5,
      videoStartOffsetMs: 35,
      calibratedLatencyMs: 12,
      songId: "song-1",
      cameraLabel: "FaceTime HD Camera",
      captureMode: "webcam",
      recordedAt: "2026-12-17T12:00:00.000Z",
    };

    it("maps song audio clock <-> video time accurately accounting for start offsets", () => {
      const expectedVideo = computeExpectedVideoTime({
        audioTimeSeconds: 7.535,
        sync,
      });
      expect(expectedVideo).toBeCloseTo(3.0, 3);

      const backToAudio = computeAudioTimeFromVideoTime({
        videoTimeSeconds: expectedVideo,
        sync,
      });
      expect(backToAudio).toBeCloseTo(7.535, 3);
    });

    it("clamps practice playback speeds to 50%–100% and handles drift correction & loop wraps", () => {
      expect(clampVideoPlaybackSpeed(0.25)).toBe(0.5);
      expect(clampVideoPlaybackSpeed(0.75)).toBe(0.75);
      expect(clampVideoPlaybackSpeed(1.5)).toBe(1.0);

      // Inside deadband (<= 14 ms): locked speed, no hard seek
      const locked = evaluateVideoAudioDrift({
        actualVideoTimeSec: 2.008,
        expectedVideoTimeSec: 2.0,
        baseSpeedRatio: 0.75,
      });
      expect(locked.needsHardSeek).toBe(false);
      expect(locked.recommendedPlaybackRate).toBe(0.75);

      // Moderate drift (+28 ms ahead): gently slows video rate without frame pop
      const nudge = evaluateVideoAudioDrift({
        actualVideoTimeSec: 2.028,
        expectedVideoTimeSec: 2.0,
        baseSpeedRatio: 0.75,
      });
      expect(nudge.needsHardSeek).toBe(false);
      expect(nudge.recommendedPlaybackRate).toBeLessThan(0.75);
      expect(nudge.recommendedPlaybackRate).toBeGreaterThan(0.71);

      // Large drift (> 45 ms) or forced resync after loop wrap: hard seek
      const hard = evaluateVideoAudioDrift({
        actualVideoTimeSec: 4.8,
        expectedVideoTimeSec: 1.0,
        baseSpeedRatio: 0.5,
        forceResync: true,
      });
      expect(hard.needsHardSeek).toBe(true);
      expect(hard.targetVideoTimeSec).toBe(1.0);
      expect(hard.recommendedPlaybackRate).toBe(0.5);

      // A/B loop wrap preserves overshoot cleanly
      const wrapped = computeLoopWrappedTime({
        timeSeconds: 5.15,
        loopEnabled: true,
        loopStartSeconds: 1.0,
        loopEndSeconds: 5.0,
      });
      expect(wrapped.didWrap).toBe(true);
      expect(wrapped.wrappedTimeSeconds).toBeCloseTo(1.15, 4);
    });
  });

  describe("LOV-294: Fretboard Edge/Marker Detection, MediaPipe Mapping & Overlay Fusion", () => {
    it("projects and inverts (string, fret) accurately across a perspective-tilted fretboard quad", () => {
      const tiltedQuad: FretboardQuad = {
        nutTop: { x: 0.07, y: 0.36 },
        nutBottom: { x: 0.09, y: 0.67 },
        bridgeTop: { x: 0.93, y: 0.29 },
        bridgeBottom: { x: 0.91, y: 0.72 },
      };
      const fb = buildFretboardGeometryFromQuad(tiltedQuad, {
        visibleFretStart: 0,
        visibleFretEnd: 12,
        lowStringAtTop: true,
      });

      expect(fb.fretLines).toHaveLength(13);
      expect(fb.stringLines).toHaveLength(6);
      expect(fb.inlayMarkers.map((m) => m.fret)).toEqual([3, 5, 7, 9, 12]);
      expect(fb.inlayMarkers.find((m) => m.fret === 12)?.isDouble).toBe(true);

      // Round-trip test across multiple strings and frets
      for (const [str, fret] of [
        [6, 3],
        [5, 5],
        [4, 7],
        [3, 9],
        [2, 10],
        [1, 12],
      ] as const) {
        const pt = projectStringFretToPoint(str, fret, fb);
        const inv = projectPointToStringFret(pt, fb);
        expect(inv.isInsideFretboard).toBe(true);
        expect(inv.string).toBe(str);
        expect(inv.fret).toBe(fret);
      }
    });

    it("detects fretboard neck boundaries and fret markers from grayscale luma frames", () => {
      const width = 320;
      const height = 180;
      const luma = makeSyntheticFretboardLuma(width, height, 0.32, 0.68);
      const detected = detectFretboardFromLumaFrame(luma, width, height);

      expect(Math.abs(detected.quad.nutTop.y - 0.32)).toBeLessThan(0.05);
      expect(Math.abs(detected.quad.nutBottom.y - 0.68)).toBeLessThan(0.05);
      expect(detected.confidence).toBeGreaterThanOrEqual(0.7);
      expect(detected.fretLines.length).toBe(13);
    });

    it("maps 21 MediaPipe Hands landmarks to guitar finger annotations and interpolates overlays at 60 fps", () => {
      const fb = buildFretboardGeometryFromQuad(DEFAULT_FRETBOARD_QUAD, {
        visibleFretStart: 0,
        visibleFretEnd: 12,
      });

      const p1 = projectStringFretToPoint(5, 5, fb);
      const p2 = projectStringFretToPoint(4, 6, fb);
      const p3 = projectStringFretToPoint(3, 7, fb);
      const p4 = projectStringFretToPoint(2, 8, fb);

      const synth = synthesizeHandLandmarksAroundFingers(
        [
          { finger: 1, x: p1.x, y: p1.y, string: 5, fret: 5, isPressing: true, confidence: 0.92 },
          { finger: 2, x: p2.x, y: p2.y, string: 4, fret: 6, isPressing: true, confidence: 0.9 },
          { finger: 3, x: p3.x, y: p3.y, string: 3, fret: 7, isPressing: true, confidence: 0.9 },
          { finger: 4, x: p4.x, y: p4.y, string: 2, fret: 8, isPressing: true, confidence: 0.88 },
        ],
        fb,
      );
      expect(synth.landmarks).toHaveLength(21);

      const mapped = mapMediaPipeLandmarksToFingers(synth.landmarks, fb, 0.91);
      expect(mapped.handPositionFret).toBe(5);
      expect(mapped.handBox).not.toBeNull();
      const indexFinger = mapped.fingers.find((f) => f.finger === 1);
      expect(indexFinger?.string).toBe(5);
      expect(indexFinger?.fret).toBe(5);

      // Synthesize a dry-DI guitar take and fuse into complete VideoOverlayData
      const sampleRate = 44100;
      const samples = synthesizeGuitarDiClip(
        { sampleRate, durationSec: 2.2 },
        [
          {
            startSec: 0.1,
            durationSec: 0.9,
            midi: 62,
            vibrato: { startOffsetSec: 0.15, rateHz: 5.5, widthCents: 32 },
          },
          {
            startSec: 1.1,
            durationSec: 0.9,
            midi: 67,
            bend: {
              semitones: 1,
              riseStartOffsetSec: 0.1,
              riseDurationSec: 0.25,
              holdDurationSec: 0.4,
            },
          },
        ],
      );
      const takeAnalysis = analyzeDiTake(samples, {
        sampleRate,
        detectChords: true,
      });

      const overlayData = buildOfflineVideoOverlayData({
        sync: {
          durationSeconds: 2.2,
          fps: 30,
          width: 960,
          height: 540,
          mimeType: "video/webm",
          audioStartOffsetSeconds: 0,
          videoStartOffsetMs: 0,
          calibratedLatencyMs: 0,
          songId: null,
          cameraLabel: "Simulated Fretboard Cam",
          captureMode: "simulated_fretboard",
          recordedAt: "2026-12-17T12:00:00.000Z",
        },
        fretboard: fb,
        rawFrames: [
          { timeSec: 0.0, handDetected: true, handConfidence: 0.91, landmarks: synth.landmarks },
          { timeSec: 0.5, handDetected: true, handConfidence: 0.92, landmarks: synth.landmarks },
          { timeSec: 1.0, handDetected: true, handConfidence: 0.9, landmarks: synth.landmarks },
          { timeSec: 1.5, handDetected: true, handConfidence: 0.91, landmarks: synth.landmarks },
          { timeSec: 2.0, handDetected: true, handConfidence: 0.89, landmarks: synth.landmarks },
        ],
        takeAnalysis,
        trackingBackend: "mediapipe-hands+cv",
      });

      expect(overlayData.analysisStatus).toBe("completed");
      expect(overlayData.frames).toHaveLength(5);
      expect(overlayData.pitchTrace.length).toBeGreaterThan(15);
      expect(overlayData.chords.length).toBeGreaterThan(0);

      // 60 fps interpolation between keyframes
      const sampled = sampleOverlayStateAtTime(overlayData, 0.25);
      expect(sampled.frame?.handDetected).toBe(true);
      expect(sampled.frame?.handPositionFret).toBe(5);
      expect(sampled.pitchWindow.length).toBeGreaterThan(0);
    });

    it("persists VideoRecording to SQLite and refines overlays via AIProvider with AIUsage logging", async () => {
      const storage = await createInMemoryStorage();
      const { repository } = storage;

      const session = repository.practiceSessions.create({
        id: "session-m14-test",
        started_at: "2026-12-17T12:00:00.000Z",
        ended_at: null,
        plan_json: { source: "m14-unit-test" },
        notes: null,
      });

      const attempt = repository.attempts.create({
        id: "attempt-m14-test",
        session_id: session.id,
        target_type: "drill",
        target_id: "video-fretboard-practice",
        tempo: 104,
        speed: 0.85,
        recording_path: "takes/attempt-m14-test.wav",
        created_at: "2026-12-17T12:01:00.000Z",
      });

      const fb = buildFretboardGeometryFromQuad(DEFAULT_FRETBOARD_QUAD);
      const initialOverlays = buildOfflineVideoOverlayData({
        sync: {
          durationSeconds: 3.0,
          fps: 30,
          width: 960,
          height: 540,
          mimeType: "video/webm",
          audioStartOffsetSeconds: 0,
          videoStartOffsetMs: 12,
          calibratedLatencyMs: 8,
          songId: null,
          cameraLabel: "Simulated Fretboard Cam",
          captureMode: "simulated_fretboard",
          recordedAt: "2026-12-17T12:01:00.000Z",
        },
        fretboard: fb,
        chordHints: [
          { startTimeSec: 0, endTimeSec: 1.5, symbol: "Dm7", confidence: 0.82, source: "di_polyphonic" },
          { startTimeSec: 1.5, endTimeSec: 3.0, symbol: "G13", confidence: 0.85, source: "di_polyphonic" },
        ],
      });

      const created = repository.videoRecordings.create({
        id: "vid-m14-unit",
        attempt_id: attempt.id,
        file_path: "videos/vid-m14-unit.webm",
        overlays_json: initialOverlays as unknown as Record<string, unknown>,
      });

      expect(repository.videoRecordings.list()).toHaveLength(1);
      expect(repository.videoRecordings.listByAttempt(attempt.id)).toHaveLength(1);

      const estimate = estimateVideoOverlayRefinementCost({
        provider: "gemini",
        model: "gemini-2.5-flash",
        frameCount: initialOverlays.frames.length,
        keyframeCount: 4,
      });
      expect(estimate.estimatedCostUsd).toBeGreaterThan(0);

      const refined = await refineVideoOverlaysWithAI(storage, {
        videoId: created.id,
        overlayData: initialOverlays,
        providerOverride: "local",
      });

      expect(refined.overlayData.aiRefinement?.applied).toBe(true);
      expect(refined.overlayData.trackingBackend).toBe("hybrid-ai-refined");
      expect(refined.overlayData.chords.length).toBeGreaterThanOrEqual(2);

      const saved = repository.videoRecordings.update({
        ...created,
        overlays_json: refined.overlayData as unknown as Record<string, unknown>,
      });
      const reparsed = parseVideoOverlayData(saved.overlays_json);
      expect(reparsed?.aiRefinement?.applied).toBe(true);

      // Verify AIUsage logged to SQLite
      const usageRows = repository.aiUsage.list();
      expect(usageRows.some((u) => u.feature === `video_overlay:${created.id}`)).toBe(true);
    });
  });
});
