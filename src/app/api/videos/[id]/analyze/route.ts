import { NextResponse } from "next/server";
import { z } from "zod";
import {
  ApprovedAIProviderSchema,
  ChordOverlaySegmentSchema,
  FretboardGeometrySchema,
  HandBoundingBoxSchema,
  HandLandmarkPointSchema,
  TrackedFingerAnnotationSchema,
  analyzeDiTake,
  buildFretboardGeometryFromQuad,
  buildOfflineVideoOverlayData,
  decodeWavPcm,
  parseVideoOverlayData,
  type ApprovedAIProvider,
  type FretboardGeometry,
  type RawTrackedVideoFrame,
  type TakeAnalysisResult,
  type VideoTrackingBackend,
} from "@/core";
import { refineVideoOverlaysWithAI } from "@/server/ai/video-overlay-refinement";
import type { AIVideoFrameAttachment } from "@/server/ai/provider";
import {
  getConfiguredMlWorkerUrl,
  getMimeTypeForVideoPath,
  getServerAssetStore,
} from "@/server/storage/assets";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

const ClientRawFrameSchema = z.object({
  timeSec: z.number().finite().nonnegative(),
  handDetected: z.boolean(),
  handConfidence: z.number().finite().min(0).max(1).default(0),
  landmarks: z.array(HandLandmarkPointSchema).optional(),
  handBox: HandBoundingBoxSchema.nullable().optional(),
  fingers: z.array(TrackedFingerAnnotationSchema).optional(),
  handPositionFret: z.number().int().min(0).max(24).nullable().optional(),
});

const AnalyzeVideoRequestSchema = z.object({
  fretboard: FretboardGeometrySchema.nullable().optional(),
  clientFrames: z.array(ClientRawFrameSchema).optional(),
  chordHints: z.array(ChordOverlaySegmentSchema).optional(),
  preferMlWorker: z.boolean().default(true),
  useAIRefinement: z.boolean().default(false),
  provider: ApprovedAIProviderSchema.optional(),
  model: z.string().min(1).optional(),
  keyframes: z
    .array(
      z.object({
        timeSec: z.number().finite().nonnegative(),
        dataBase64: z.string().min(1),
        mimeType: z.enum(["image/jpeg", "image/png"]),
      }),
    )
    .max(6)
    .optional(),
});

interface MlWorkerVideoTrackResult {
  backend?: string;
  fretboard?: {
    quad?: FretboardGeometry["quad"];
    visibleFretStart?: number;
    visibleFretEnd?: number;
    confidence?: number;
    source?: FretboardGeometry["source"];
  } | null;
  frames?: RawTrackedVideoFrame[];
}

async function tryMlWorkerVideoTracking(
  videoBytes: Uint8Array,
  fileName: string,
  mimeType: string,
): Promise<MlWorkerVideoTrackResult | null> {
  try {
    const workerUrl = await getConfiguredMlWorkerUrl();
    const healthRes = await fetch(`${workerUrl}/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!healthRes.ok) return null;
    const health = (await healthRes.json()) as {
      backends?: { video_track?: { mediapipe_hands?: boolean } };
    };
    if (!health.backends?.video_track?.mediapipe_hands) {
      return null;
    }

    const form = new FormData();
    const copyBuf = new ArrayBuffer(videoBytes.byteLength);
    new Uint8Array(copyBuf).set(videoBytes);
    form.append("file", new Blob([copyBuf], { type: mimeType }), fileName);
    form.append("target_fps", "12");

    const submitRes = await fetch(`${workerUrl}/jobs/video-track`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(5000),
    });
    if (!submitRes.ok) return null;
    const submitted = (await submitRes.json()) as { job_id?: string };
    if (!submitted.job_id) return null;

    // Poll briefly for offline tracking completion (up to 25s)
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 350));
      const statusRes = await fetch(`${workerUrl}/jobs/${submitted.job_id}`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!statusRes.ok) break;
      const snap = (await statusRes.json()) as {
        status?: string;
        result?: MlWorkerVideoTrackResult;
      };
      if (snap.status === "completed" && snap.result) {
        return snap.result;
      }
      if (snap.status === "failed") {
        return null;
      }
    }
  } catch {
    // Graceful fallback when local ML worker is offline or lacks mediapipe
  }
  return null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const storage = await getServerStorage();
    const { repository } = storage;

    const video = repository.videoRecordings.getById(id);
    if (!video) {
      return NextResponse.json(
        { error: "Video recording not found" },
        { status: 404 },
      );
    }

    const rawBody: unknown = await request.json().catch(() => ({}));
    const parsedBody = AnalyzeVideoRequestSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          error:
            parsedBody.error.issues[0]?.message ??
            "Invalid video analysis request payload",
        },
        { status: 400 },
      );
    }
    const reqData = parsedBody.data;

    const existingOverlays = parseVideoOverlayData(video.overlays_json);
    const attempt = repository.attempts.getById(video.attempt_id);
    const assetStore = getServerAssetStore();

    const syncMeta = existingOverlays?.sync ?? {
      durationSeconds: 4,
      fps: 30,
      width: 1280,
      height: 720,
      mimeType: getMimeTypeForVideoPath(video.file_path),
      audioStartOffsetSeconds: 0,
      videoStartOffsetMs: 0,
      calibratedLatencyMs: 0,
      songId: attempt?.target_type === "song" ? attempt.target_id : null,
      cameraLabel: "Single Fretboard Camera",
      captureMode: "webcam" as const,
      recordedAt: attempt?.created_at ?? new Date().toISOString(),
    };

    // 1. Try local Python ML worker MediaPipe Hands pass if available and requested
    let rawFrames: RawTrackedVideoFrame[] = reqData.clientFrames ?? [];
    let fretboard: FretboardGeometry | null =
      reqData.fretboard ?? existingOverlays?.fretboard ?? null;
    let trackingBackend: VideoTrackingBackend =
      rawFrames.some((f) => (f.landmarks?.length ?? 0) >= 21)
        ? "mediapipe-hands+cv"
        : "browser-cv-fallback";

    if (reqData.preferMlWorker && rawFrames.length === 0) {
      const videoAsset = await assetStore.get(video.file_path);
      if (videoAsset) {
        const workerResult = await tryMlWorkerVideoTracking(
          videoAsset.data,
          video.file_path.split("/").pop() || `${video.id}.webm`,
          syncMeta.mimeType,
        );
        if (
          workerResult &&
          workerResult.backend === "mediapipe-hands+cv" &&
          Array.isArray(workerResult.frames) &&
          workerResult.frames.length > 0
        ) {
          rawFrames = workerResult.frames;
          trackingBackend = "mediapipe-hands+cv";
          if (workerResult.fretboard?.quad && !reqData.fretboard) {
            fretboard = buildFretboardGeometryFromQuad(
              workerResult.fretboard.quad,
              {
                visibleFretStart: workerResult.fretboard.visibleFretStart ?? 0,
                visibleFretEnd: workerResult.fretboard.visibleFretEnd ?? 12,
                confidence: workerResult.fretboard.confidence ?? 0.88,
                source: "mediapipe_calibrated",
              },
            );
          }
        }
      }
    }

    // 2. Run offline DI audio analysis on the linked Attempt WAV (pitch contour + bends/vibrato + polyphonic chords)
    let takeAnalysis: TakeAnalysisResult | null = null;
    if (attempt?.recording_path) {
      const audioAsset = await assetStore.get(attempt.recording_path);
      if (audioAsset) {
        try {
          const decoded = decodeWavPcm(audioAsset.data);
          const mono = decoded.channels[0];
          if (mono && mono.length > 0) {
            takeAnalysis = analyzeDiTake(mono, {
              sampleRate: decoded.sampleRate,
              latencyCompensationMs: 0, // already compensated when WAV was persisted
              detectChords: true,
            });
          }
        } catch {
          // Proceed gracefully if WAV is non-standard or empty
        }
      }
    }

    // 3. Fuse offline MediaPipe/CV fretboard + hand tracking with DI pitch & chord overlays
    let overlayData = buildOfflineVideoOverlayData({
      sync: syncMeta,
      fretboard,
      rawFrames,
      takeAnalysis,
      chordHints: reqData.chordHints,
      trackingBackend,
    });

    // 4. Optional multimodal AI refinement via swappable AIProvider (OpenAI/Gemini/xAI/Local)
    let aiResult: {
      provider: ApprovedAIProvider;
      model: string;
      costEstimateUsd: number;
      executionMode: "live-api" | "dsp-simulated";
      summary: string;
    } | null = null;

    if (reqData.useAIRefinement) {
      const refined = await refineVideoOverlaysWithAI(storage, {
        videoId: video.id,
        overlayData,
        keyframes: reqData.keyframes as readonly AIVideoFrameAttachment[] | undefined,
        providerOverride: reqData.provider,
        modelOverride: reqData.model,
      });
      overlayData = refined.overlayData;
      aiResult = {
        provider: refined.provider,
        model: refined.model,
        costEstimateUsd: refined.costEstimateUsd,
        executionMode: refined.executionMode,
        summary: refined.summary,
      };
    }

    // 5. Persist per-frame overlay metadata into VideoRecording.overlays_json
    const updated = repository.videoRecordings.update({
      ...video,
      overlays_json: overlayData as unknown as Record<string, unknown>,
    });

    return NextResponse.json({
      video: {
        ...updated,
        overlays: overlayData,
        mediaUrl: `/api/videos/${updated.id}/media`,
        audioUrl: attempt?.recording_path
          ? `/api/attempts/${attempt.id}/audio`
          : null,
        attempt,
      },
      aiRefinement: aiResult,
      stats: {
        frameCount: overlayData.frames.length,
        handDetectedFrames: overlayData.frames.filter((f) => f.handDetected).length,
        chordCount: overlayData.chords.length,
        pitchPointCount: overlayData.pitchTrace.length,
        trackingBackend: overlayData.trackingBackend,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to run offline video tracking and overlay analysis";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
