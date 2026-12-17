import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  AttemptSchema,
  TargetTypeSchema,
  VideoOverlayDataSchema,
  VideoRecordingSchema,
  VideoSyncMetadataSchema,
  createPendingVideoOverlayData,
  parseVideoOverlayData,
  toUtcDateKey,
  type Attempt,
  type VideoRecording,
} from "@/core";
import {
  getServerAssetStore,
  getVideoExtensionFromMime,
} from "@/server/storage/assets";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

function enrichVideoRecording(
  video: VideoRecording,
  attempt: Attempt | null,
) {
  const overlays = parseVideoOverlayData(video.overlays_json);
  return {
    ...video,
    overlays,
    mediaUrl: `/api/videos/${video.id}/media`,
    audioUrl: attempt?.recording_path ? `/api/attempts/${attempt.id}/audio` : null,
    attempt,
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const attemptId = searchParams.get("attemptId")?.trim() || null;
  const songId = searchParams.get("songId")?.trim() || null;

  const { repository } = await getServerStorage();
  const rawVideos = attemptId
    ? repository.videoRecordings.listByAttempt(attemptId)
    : repository.videoRecordings.list();

  const enriched = rawVideos
    .map((video) => {
      const attempt = repository.attempts.getById(video.attempt_id);
      return enrichVideoRecording(video, attempt);
    })
    .filter((item) => {
      if (!songId) return true;
      return (
        item.overlays?.sync.songId === songId ||
        (item.attempt?.target_type === "song" &&
          item.attempt?.target_id === songId)
      );
    });

  return NextResponse.json({ videos: enriched });
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const videoFile = formData.get("video");
    if (!(videoFile instanceof File)) {
      return NextResponse.json(
        { error: "Missing video file blob (field: video)" },
        { status: 400 },
      );
    }

    const videoBytes = new Uint8Array(await videoFile.arrayBuffer());
    if (videoBytes.byteLength === 0) {
      return NextResponse.json(
        { error: "Uploaded video file is empty" },
        { status: 400 },
      );
    }

    const { adapter, repository } = await getServerStorage();
    const assetStore = getServerAssetStore();

    const requestedAttemptId = String(formData.get("attempt_id") ?? "").trim();
    const rawSyncJson = formData.get("sync_json");
    const rawOverlaysJson = formData.get("overlays_json");
    const audioFile = formData.get("audio");

    const nowIso = new Date().toISOString();
    const ext = getVideoExtensionFromMime(videoFile.type, videoFile.name);
    const videoId = `vid-${crypto.randomUUID().slice(0, 12)}`;
    const videoPath = `videos/${videoId}${ext}`;

    // Parse sync metadata
    let parsedSync = VideoSyncMetadataSchema.parse({
      durationSeconds: Number(formData.get("duration_seconds") ?? 0) || 0,
      fps: Number(formData.get("fps") ?? 30) || 30,
      width: Number(formData.get("width") ?? 1280) || 1280,
      height: Number(formData.get("height") ?? 720) || 720,
      mimeType: videoFile.type || "video/webm",
      audioStartOffsetSeconds: Number(formData.get("start_offset_seconds") ?? 0) || 0,
      videoStartOffsetMs: Number(formData.get("video_start_offset_ms") ?? 0) || 0,
      calibratedLatencyMs: Number(formData.get("calibrated_latency_ms") ?? 0) || 0,
      songId: String(formData.get("song_id") ?? "").trim() || null,
      cameraLabel:
        String(formData.get("camera_label") ?? "").trim() ||
        "Single Fretboard Camera",
      captureMode:
        formData.get("capture_mode") === "simulated_fretboard"
          ? "simulated_fretboard"
          : "webcam",
      recordedAt: nowIso,
    });

    if (typeof rawSyncJson === "string" && rawSyncJson.trim()) {
      const candidate = JSON.parse(rawSyncJson) as Record<string, unknown>;
      parsedSync = VideoSyncMetadataSchema.parse({
        ...parsedSync,
        ...candidate,
        mimeType:
          (typeof candidate.mimeType === "string" && candidate.mimeType) ||
          parsedSync.mimeType,
        recordedAt:
          (typeof candidate.recordedAt === "string" && candidate.recordedAt) ||
          nowIso,
      });
    }

    let overlayData = createPendingVideoOverlayData(parsedSync);
    if (typeof rawOverlaysJson === "string" && rawOverlaysJson.trim()) {
      const parsedOverlay = VideoOverlayDataSchema.safeParse(
        JSON.parse(rawOverlaysJson),
      );
      if (parsedOverlay.success) {
        overlayData = parsedOverlay.data;
      }
    }

    // Store video blob in local NodeFsAssetStore
    await assetStore.put(videoPath, videoBytes, {
      contentType: parsedSync.mimeType || "video/webm",
      custom: {
        videoId,
        durationSeconds: String(parsedSync.durationSeconds),
        audioStartOffsetSeconds: String(parsedSync.audioStartOffsetSeconds),
        videoStartOffsetMs: String(parsedSync.videoStartOffsetMs),
        cameraLabel: parsedSync.cameraLabel,
      },
    });

    // Optional dry-DI WAV audio upload when creating a fresh synced Attempt alongside the VideoRecording
    let savedAudioPath: string | null = null;
    const newAttemptId = requestedAttemptId || `attempt-${crypto.randomUUID()}`;
    if (audioFile instanceof File && audioFile.size > 0) {
      const audioBytes = new Uint8Array(await audioFile.arrayBuffer());
      savedAudioPath = `takes/${newAttemptId}.wav`;
      await assetStore.put(savedAudioPath, audioBytes, {
        contentType: "audio/wav",
        custom: {
          startOffsetSeconds: String(parsedSync.audioStartOffsetSeconds),
          calibratedLatencyMs: String(parsedSync.calibratedLatencyMs),
          sampleRate: String(Number(formData.get("sample_rate") ?? 48000) || 48000),
        },
      });
    }

    try {
      const persisted = adapter.transaction(() => {
        let linkedAttempt = requestedAttemptId
          ? repository.attempts.getById(requestedAttemptId)
          : null;

        if (!linkedAttempt) {
          const targetTypeParsed = TargetTypeSchema.safeParse(
            String(formData.get("target_type") ?? (parsedSync.songId ? "song" : "drill")),
          );
          const targetType = targetTypeParsed.success
            ? targetTypeParsed.data
            : "song";
          const targetId =
            String(formData.get("target_id") ?? "").trim() ||
            parsedSync.songId ||
            "video-practice-take";
          const tempo = Number(formData.get("tempo") ?? 108);
          const speed = Number(formData.get("speed") ?? 1.0);

          // Reuse open today session or create one
          const todayDate = toUtcDateKey(nowIso);
          const existingSession = repository.practiceSessions
            .list()
            .find((s) => s.ended_at === null && toUtcDateKey(s.started_at) === todayDate);
          const sessionId =
            existingSession?.id ??
            repository.practiceSessions.create({
              id: `session-${crypto.randomUUID()}`,
              started_at: nowIso,
              ended_at: null,
              plan_json: { source: "m14-video-practice" },
              notes: null,
            }).id;

          linkedAttempt = repository.attempts.create(
            AttemptSchema.parse({
              id: newAttemptId,
              session_id: sessionId,
              target_type: targetType,
              target_id: targetId,
              tempo: Number.isFinite(tempo) && tempo > 0 ? tempo : 108,
              speed: Number.isFinite(speed)
                ? Math.max(0.25, Math.min(1.0, speed))
                : 1.0,
              recording_path: savedAudioPath,
              created_at: nowIso,
            }),
          );
        } else if (savedAudioPath && !linkedAttempt.recording_path) {
          linkedAttempt = repository.attempts.update({
            ...linkedAttempt,
            recording_path: savedAudioPath,
          });
        }

        const videoRecording = repository.videoRecordings.create(
          VideoRecordingSchema.parse({
            id: videoId,
            attempt_id: linkedAttempt.id,
            file_path: videoPath,
            overlays_json: overlayData as unknown as Record<string, unknown>,
          }),
        );

        return { videoRecording, attempt: linkedAttempt };
      });

      return NextResponse.json(
        {
          video: enrichVideoRecording(persisted.videoRecording, persisted.attempt),
        },
        { status: 201 },
      );
    } catch (err) {
      await assetStore.delete(videoPath).catch(() => undefined);
      if (savedAudioPath) {
        await assetStore.delete(savedAudioPath).catch(() => undefined);
      }
      throw err;
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save video recording";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
