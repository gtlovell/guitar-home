"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Camera,
  CameraOff,
  CheckCircle2,
  Circle,
  Film,
  Square,
  Trash2,
  Video,
} from "lucide-react";
import {
  encodeMonoWavPcm16,
  synthesizeGuitarDiClip,
  type Song,
  type VideoCaptureMode,
} from "@/core";
import { getDryDiInputManager } from "@/lib/audio/di-input";
import {
  getSingleCameraCaptureManager,
  type VideoInputDeviceOption,
} from "@/lib/video/camera-capture";
import { useTransportStore } from "@/lib/transport/transport-store";
import {
  VideoReviewPlayer,
  type EnrichedVideoRecordingItem,
} from "./VideoReviewPlayer";

/**
 * Generates a realistic clean dry-DI electric guitar chord + melody WAV clip
 * matching the recorded take duration when a physical USB DI interface is not
 * armed (e.g., Simulated Fretboard Cam testing & offline review).
 */
function buildFallbackDiGuitarWav(durationSeconds: number): Uint8Array {
  const sampleRate = 44100;
  const safeDur = Math.max(1.2, Math.min(12, durationSeconds));
  const segDur = safeDur / 3;

  // Dm7 -> G13 -> Cmaj7 singing guitar phrases with subtle vibrato & bends
  const samples = synthesizeGuitarDiClip(
    { sampleRate, durationSec: safeDur },
    [
      {
        startSec: 0.05,
        durationSec: Math.max(0.35, segDur - 0.1),
        midi: 62, // D4
        vibrato: {
          startOffsetSec: 0.12,
          rateHz: 5.5,
          widthCents: 32,
        },
      },
      {
        startSec: segDur + 0.05,
        durationSec: Math.max(0.35, segDur - 0.1),
        midi: 67, // G4
        bend: {
          semitones: 1,
          riseStartOffsetSec: 0.08,
          riseDurationSec: Math.max(0.1, (segDur - 0.1) * 0.25),
          holdDurationSec: Math.max(0.12, (segDur - 0.1) * 0.4),
        },
      },
      {
        startSec: segDur * 2 + 0.05,
        durationSec: Math.max(0.35, segDur - 0.1),
        midi: 64, // E4
        vibrato: {
          startOffsetSec: 0.12,
          rateHz: 5.2,
          widthCents: 28,
        },
      },
    ],
  );
  return encodeMonoWavPcm16(samples, sampleRate);
}

export function VideoPracticeStudio() {
  const searchParams = useSearchParams();
  const initialVideoId = searchParams.get("videoId");

  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const recordingTimerRef = useRef<number | null>(null);

  const [cameras, setCameras] = useState<VideoInputDeviceOption[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>("simulated");
  const [captureMode, setCaptureMode] = useState<VideoCaptureMode>(
    "simulated_fretboard",
  );
  const [previewActive, setPreviewActive] = useState(false);
  const [activeCameraLabel, setActiveCameraLabel] = useState<string | null>(
    null,
  );
  const [isRecording, setIsRecording] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);

  const [songs, setSongs] = useState<Song[]>([]);
  const [selectedSongId, setSelectedSongId] = useState<string>("");
  const [videos, setVideos] = useState<EnrichedVideoRecordingItem[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(
    initialVideoId,
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const bpm = useTransportStore((s) => s.bpm);
  const speed = useTransportStore((s) => s.speed);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);

  const fetchVideos = useCallback(async () => {
    const res = await fetch("/api/videos", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { videos: EnrichedVideoRecordingItem[] };
    setVideos(data.videos);
    setSelectedVideoId((prev) => {
      if (prev && data.videos.some((v) => v.id === prev)) return prev;
      return data.videos[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    void fetchVideos();
    fetch("/api/songs", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { songs?: Song[] } | null) => {
        if (data?.songs) setSongs(data.songs);
      })
      .catch(() => undefined);

    void getSingleCameraCaptureManager()
      .enumerateVideoDevices()
      .then((devs) => {
        setCameras(devs);
      });

    return () => {
      if (recordingTimerRef.current !== null) {
        window.clearInterval(recordingTimerRef.current);
      }
      getSingleCameraCaptureManager().stopPreview();
    };
  }, [fetchVideos]);

  const selectedVideo =
    videos.find((v) => v.id === selectedVideoId) ?? videos[0] ?? null;

  const handleStartPreview = async (overrideMode?: VideoCaptureMode) => {
    setErrorMessage(null);
    const manager = getSingleCameraCaptureManager();
    const targetMode =
      overrideMode ??
      (selectedCameraId === "simulated" ? "simulated_fretboard" : "webcam");

    try {
      const started = await manager.startPreview({
        mode: targetMode,
        deviceId: selectedCameraId === "simulated" ? undefined : selectedCameraId,
      });
      setCaptureMode(started.mode);
      setActiveCameraLabel(started.cameraLabel);
      setPreviewActive(true);
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = started.stream;
        await previewVideoRef.current.play().catch(() => undefined);
      }
      setStatusMessage(
        `Single-camera preview active: ${started.cameraLabel} (${started.width}×${started.height} @ ${started.fps} fps). Frame frets 1–12 inside the guide.`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Could not open camera. Try Simulated Fretboard Cam to test offline.",
      );
    }
  };

  const handleStopPreview = () => {
    getSingleCameraCaptureManager().stopPreview();
    if (previewVideoRef.current) {
      previewVideoRef.current.srcObject = null;
    }
    setPreviewActive(false);
    setActiveCameraLabel(null);
    setIsRecording(false);
  };

  const handleToggleRecord = async () => {
    setErrorMessage(null);
    const cam = getSingleCameraCaptureManager();
    const di = getDryDiInputManager();

    if (!isRecording) {
      if (!cam.isPreviewActive()) {
        await handleStartPreview();
      }
      if (!cam.isPreviewActive()) return;

      const totalLatencyMs = activeDeviceProfile
        ? activeDeviceProfile.inputLatencyMs + activeDeviceProfile.outputLatencyMs
        : 0;
      const audioStartPerfMs = performance.now();

      if (di.isArmed()) {
        di.startTakeRecording(0);
      }

      try {
        cam.startRecording({
          audioStartOffsetSeconds: 0,
          calibratedLatencyMs: totalLatencyMs,
          songId: selectedSongId || null,
          audioClockStartPerfMs: audioStartPerfMs,
        });
        setIsRecording(true);
        setRecordingElapsedSec(0);
        const startTs = performance.now();
        recordingTimerRef.current = window.setInterval(() => {
          setRecordingElapsedSec(
            Number(((performance.now() - startTs) / 1000).toFixed(1)),
          );
        }, 100);
        setStatusMessage(
          di.isArmed()
            ? "Recording synchronized single-camera video + calibrated dry-DI take..."
            : "Recording synchronized single-camera fretboard video (with reference DI pitch track)...",
        );
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : "Failed to start video recording",
        );
      }
      return;
    }

    // Stop recording, persist VideoRecording + linked Attempt to local asset store & SQLite
    if (recordingTimerRef.current !== null) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    setIsRecording(false);
    setIsSaving(true);

    try {
      const totalLatencyMs = activeDeviceProfile
        ? activeDeviceProfile.inputLatencyMs + activeDeviceProfile.outputLatencyMs
        : 0;

      const videoResult = await cam.stopRecording();
      let wavBytes: Uint8Array;
      let sampleRate = 44100;

      if (di.isArmed()) {
        const take = di.stopTakeRecording(totalLatencyMs);
        wavBytes = take.wavBytes;
        sampleRate = take.sampleRate;
      } else {
        wavBytes = buildFallbackDiGuitarWav(videoResult.sync.durationSeconds);
      }

      const form = new FormData();
      const videoExt = videoResult.mimeType.includes("mp4") ? "mp4" : "webm";
      form.append(
        "video",
        new File([videoResult.blob], `practice-video-${Date.now()}.${videoExt}`, {
          type: videoResult.mimeType,
        }),
      );

      const wavCopy = new ArrayBuffer(wavBytes.byteLength);
      new Uint8Array(wavCopy).set(wavBytes);
      form.append(
        "audio",
        new File([wavCopy], `practice-di-${Date.now()}.wav`, {
          type: "audio/wav",
        }),
      );

      form.append("sync_json", JSON.stringify(videoResult.sync));
      form.append("target_type", selectedSongId ? "song" : "drill");
      form.append("target_id", selectedSongId || "video-fretboard-practice");
      form.append("tempo", String(bpm));
      form.append("speed", String(Number((Math.max(50, speed) / 100).toFixed(2))));
      form.append("sample_rate", String(sampleRate));

      const res = await fetch("/api/videos", {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || "Failed to persist VideoRecording");
      }

      const data = (await res.json()) as { video: EnrichedVideoRecordingItem };
      setVideos((prev) => [data.video, ...prev]);
      setSelectedVideoId(data.video.id);
      setStatusMessage(
        `Saved VideoRecording (${videoResult.sync.durationSeconds.toFixed(1)}s, video/audio offset ${videoResult.sync.videoStartOffsetMs.toFixed(1)} ms) linked to Attempt ${data.video.attempt_id.slice(0, 14)}. Click "Analyze Overlays (Offline)" to track hand & pitch.`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to save video recording",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteVideo = async (videoId: string) => {
    const res = await fetch(`/api/videos/${videoId}`, { method: "DELETE" });
    if (!res.ok) return;
    setVideos((prev) => {
      const next = prev.filter((v) => v.id !== videoId);
      if (selectedVideoId === videoId) {
        setSelectedVideoId(next[0]?.id ?? null);
      }
      return next;
    });
    setStatusMessage("Deleted video recording from local storage.");
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-5 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p
            className="m-0 text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--studio-primary-text)" }}
          >
            Milestone 14 · Single-Camera Fretboard Analysis
          </p>
          <h1 className="m-0 mt-1 text-2xl font-bold tracking-tight">
            Video Practice &amp; Fretboard Overlays
          </h1>
          <p
            className="m-0 mt-1 max-w-2xl text-sm"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Record a single fretboard-framed camera synced to your dry-DI take,
            run offline MediaPipe Hands + fretboard tracking, and review at
            50%–100% speed with A/B looping and toggleable chord, hand, and
            pitch-trace overlays.
          </p>
        </div>
      </header>

      {/* Top Row: Single-Camera Capture + Saved Takes List */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        {/* Single-Camera Fretboard Capture Panel (LOV-291) */}
        <section
          aria-label="Single-camera webcam capture"
          data-testid="video-capture-panel"
          className="flex flex-col gap-4 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Camera
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-primary-text)" }}
              />
              <h2 className="m-0 text-sm font-semibold">
                Single-Camera Fretboard Capture
              </h2>
            </div>
            <span
              className="rounded-md px-2 py-0.5 font-mono text-[11px]"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-muted)",
              }}
            >
              {captureMode === "simulated_fretboard"
                ? "Simulated Fretboard Cam"
                : activeCameraLabel ?? "Webcam Ready"}
            </span>
          </div>

          {/* Camera & Backing Track Selection */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="video-camera-select"
                className="text-xs font-medium"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Camera Feed (Single-Camera Framing)
              </label>
              <select
                id="video-camera-select"
                data-testid="video-camera-select"
                value={selectedCameraId}
                onChange={(e) => {
                  const next = e.target.value;
                  setSelectedCameraId(next);
                  setCaptureMode(
                    next === "simulated" ? "simulated_fretboard" : "webcam",
                  );
                }}
                className="h-9 rounded-lg px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="simulated">
                  Simulated Fretboard Cam (12-Fret Demo / Offline)
                </option>
                {cameras.map((cam) => (
                  <option key={cam.deviceId || cam.label} value={cam.deviceId}>
                    {cam.label}
                  </option>
                ))}
                {cameras.length === 0 ? (
                  <option value="default">Default System Webcam</option>
                ) : null}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="video-song-select"
                className="text-xs font-medium"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Sync to Song / Backing (Optional)
              </label>
              <select
                id="video-song-select"
                data-testid="video-song-select"
                value={selectedSongId}
                onChange={(e) => setSelectedSongId(e.target.value)}
                className="h-9 rounded-lg px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="">Standalone Dry-DI Practice Take</option>
                {songs.map((song) => (
                  <option key={song.id} value={song.id}>
                    {song.title} ({song.duration.toFixed(0)}s)
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Live Preview Stage with Fretboard Alignment Reticle */}
          <div
            className="relative aspect-video w-full overflow-hidden rounded-lg"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
            }}
          >
            <video
              ref={previewVideoRef}
              width={960}
              height={540}
              muted
              playsInline
              data-testid="camera-preview-video"
              className="h-full w-full object-contain"
            />

            {/* Single-camera fretboard framing guide */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <div
                className="h-[38%] w-[84%] rounded-md border-2 border-dashed"
                style={{
                  borderColor: isRecording
                    ? "var(--studio-danger)"
                    : "rgba(245, 158, 11, 0.55)",
                }}
              >
                <span
                  className="inline-block rounded-br px-2 py-0.5 font-mono text-[10px]"
                  style={{
                    backgroundColor: "rgba(12, 14, 18, 0.78)",
                    color: "var(--studio-primary-text)",
                  }}
                >
                  Frame frets 1–12 horizontally here
                </span>
              </div>
            </div>

            {!previewActive ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55 p-4 text-center">
                <Video
                  aria-hidden="true"
                  className="h-8 w-8"
                  style={{ color: "var(--studio-ink-muted)" }}
                />
                <p
                  className="m-0 text-xs"
                  style={{ color: "var(--studio-ink-secondary)" }}
                >
                  Start camera preview to align your fretboard before recording.
                </p>
              </div>
            ) : null}

            {isRecording ? (
              <div
                data-testid="video-recording-indicator"
                className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-xs font-semibold tabular-nums"
                style={{
                  backgroundColor: "rgba(127, 29, 29, 0.9)",
                  color: "#fecaca",
                  border: "1px solid var(--studio-danger)",
                }}
              >
                <span className="h-2 w-2 rounded-full bg-red-400" />
                <span>REC {recordingElapsedSec.toFixed(1)}s</span>
              </div>
            ) : null}
          </div>

          {/* Capture Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {!previewActive ? (
              <button
                type="button"
                onClick={() => void handleStartPreview()}
                data-testid="start-camera-preview-btn"
                className="inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-xs font-medium"
                style={{
                  backgroundColor: "var(--studio-surface-hover)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                <Camera aria-hidden="true" className="h-4 w-4" />
                <span>Start Camera Preview</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isRecording}
                onClick={handleStopPreview}
                data-testid="stop-camera-preview-btn"
                className="inline-flex h-9 items-center gap-2 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-secondary)",
                }}
              >
                <CameraOff aria-hidden="true" className="h-4 w-4" />
                <span>Stop Preview</span>
              </button>
            )}

            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleToggleRecord()}
              data-testid="toggle-record-video-btn"
              className="inline-flex h-9 items-center gap-2 rounded-lg px-4 text-xs font-semibold disabled:opacity-50"
              style={{
                backgroundColor: isRecording
                  ? "var(--studio-danger)"
                  : "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              {isRecording ? (
                <>
                  <Square aria-hidden="true" className="h-3.5 w-3.5 fill-current" />
                  <span>Stop &amp; Save Video Take</span>
                </>
              ) : (
                <>
                  <Circle aria-hidden="true" className="h-3.5 w-3.5 fill-current" />
                  <span>
                    {isSaving
                      ? "Saving VideoRecording..."
                      : "Record Synced Video + DI Take"}
                  </span>
                </>
              )}
            </button>
          </div>

          {statusMessage ? (
            <p
              role="status"
              data-testid="video-capture-status"
              className="m-0 rounded-lg px-3 py-2 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              {statusMessage}
            </p>
          ) : null}

          {errorMessage ? (
            <p
              role="alert"
              className="m-0 rounded-lg px-3 py-2 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-danger)",
                color: "var(--studio-danger)",
              }}
            >
              {errorMessage}
            </p>
          ) : null}
        </section>

        {/* Saved Video Recordings Library */}
        <section
          aria-label="Saved practice video recordings"
          data-testid="video-recordings-list"
          className="flex flex-col gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Film
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-accent)" }}
              />
              <h2 className="m-0 text-sm font-semibold">
                Recorded Video Takes ({videos.length})
              </h2>
            </div>
          </div>

          {videos.length === 0 ? (
            <div
              className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg p-6 text-center text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px dashed var(--studio-border-strong)",
                color: "var(--studio-ink-muted)",
              }}
            >
              <Film aria-hidden="true" className="h-6 w-6 opacity-60" />
              <p className="m-0">
                No practice videos recorded yet. Start camera preview and record
                a synced fretboard take to analyze hand position, chords, and DI
                pitch trace.
              </p>
            </div>
          ) : (
            <ul className="m-0 flex max-h-[380px] list-none flex-col gap-2 overflow-y-auto p-0">
              {videos.map((item) => {
                const isSelected = selectedVideo?.id === item.id;
                const analyzed = item.overlays?.analysisStatus === "completed";
                const aiRefined = Boolean(item.overlays?.aiRefinement?.applied);
                return (
                  <li
                    key={item.id}
                    data-testid={`video-recording-item-${item.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg p-2.5"
                    style={{
                      backgroundColor: isSelected
                        ? "var(--studio-surface-hover)"
                        : "var(--studio-rail)",
                      border: `1px solid ${
                        isSelected
                          ? "var(--studio-primary)"
                          : "var(--studio-border)"
                      }`,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedVideoId(item.id)}
                      className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left"
                    >
                      <div className="flex w-full items-center gap-2">
                        <span className="truncate text-xs font-semibold">
                          {item.overlays?.sync.cameraLabel ?? "Practice Video"}
                        </span>
                        {aiRefined ? (
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]"
                            style={{
                              backgroundColor: "var(--studio-accent-soft)",
                              color: "var(--studio-accent)",
                            }}
                          >
                            AI Refined
                          </span>
                        ) : analyzed ? (
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px]"
                            style={{
                              backgroundColor: "var(--studio-well)",
                              color: "var(--studio-success)",
                            }}
                          >
                            <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                            Tracked
                          </span>
                        ) : (
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]"
                            style={{
                              backgroundColor: "var(--studio-well)",
                              color: "var(--studio-ink-muted)",
                            }}
                          >
                            Pending
                          </span>
                        )}
                      </div>
                      <span
                        className="font-mono text-[11px] tabular-nums"
                        style={{ color: "var(--studio-ink-muted)" }}
                      >
                        {(item.overlays?.sync.durationSeconds ?? 0).toFixed(1)}s ·{" "}
                        {item.attempt ? `${item.attempt.tempo} BPM` : "Take"} ·{" "}
                        {item.overlays?.frames.length ?? 0} frames
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDeleteVideo(item.id)}
                      aria-label={`Delete video recording ${item.id}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink-muted)",
                      }}
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Synchronized Video Review & 60fps Overlay Stage */}
      {selectedVideo ? (
        <VideoReviewPlayer
          video={selectedVideo}
          onVideoUpdated={(updated) => {
            setVideos((prev) =>
              prev.map((v) => (v.id === updated.id ? updated : v)),
            );
          }}
        />
      ) : null}
    </div>
  );
}
