"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Activity,
  Eye,
  EyeOff,
  Grid,
  Hand,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  buildFretboardGeometryFromQuad,
  clampVideoPlaybackSpeed,
  computeAudioTimeFromVideoTime,
  computeExpectedVideoTime,
  computeLoopWrappedTime,
  evaluateVideoAudioDrift,
  formatUsdCost,
  type Attempt,
  type OverlayLayerVisibility,
  type VideoOverlayData,
  type VideoRecording,
} from "@/core";
import { decodeAudioArrayBuffer } from "@/lib/audio/audio-context";
import {
  StudioPlaybackEngine,
  type PlaybackTrackSource,
} from "@/lib/audio/playback-engine";
import { runOfflineBrowserVideoTracking } from "@/lib/video/offline-tracker";
import { renderVideoOverlaysToCanvas } from "@/lib/video/overlay-renderer";
import { formatPreciseTimecode } from "@/lib/transport/transport-store";

export interface EnrichedVideoRecordingItem extends VideoRecording {
  overlays: VideoOverlayData | null;
  mediaUrl: string;
  audioUrl: string | null;
  attempt: Attempt | null;
}

interface VideoReviewPlayerProps {
  video: EnrichedVideoRecordingItem;
  onVideoUpdated: (updated: EnrichedVideoRecordingItem) => void;
}

const SPEED_PRESETS = [50, 65, 75, 85, 100] as const;

function rangeStyle(value: number, min: number, max: number): CSSProperties {
  return {
    "--control-value": value,
    "--attr-min": min,
    "--attr-max": max,
  } as CSSProperties;
}

export function VideoReviewPlayer({
  video,
  onVideoUpdated,
}: VideoReviewPlayerProps) {
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const audioEngineRef = useRef<StudioPlaybackEngine | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastAudioTimeRef = useRef<number>(0);

  const overlays = video.overlays;
  const sync = useMemo(
    () =>
      overlays?.sync ?? {
        durationSeconds: 4,
        fps: 30,
        width: 960,
        height: 540,
        mimeType: "video/webm",
        audioStartOffsetSeconds: 0,
        videoStartOffsetMs: 0,
        calibratedLatencyMs: 0,
        songId: null,
        cameraLabel: "Single Fretboard Camera",
        captureMode: "webcam" as const,
        recordedAt: video.attempt?.created_at ?? "2026-01-01T00:00:00.000Z",
      },
    [overlays?.sync, video.attempt?.created_at],
  );

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(Math.max(0.5, sync.durationSeconds || 4));
  const [speedPercent, setSpeedPercent] = useState(100);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStart, setLoopStart] = useState(0);
  const [loopEnd, setLoopEnd] = useState(
    Number(Math.min(Math.max(0.5, sync.durationSeconds || 4), 4).toFixed(2)),
  );
  const [audioMuted, setAudioMuted] = useState(false);
  const [hasAudioTrack, setHasAudioTrack] = useState(false);
  const [hasBackingTrack, setHasBackingTrack] = useState(false);
  const [diGain, setDiGain] = useState(1.0);
  const [backingGain, setBackingGain] = useState(0.75);
  const [syncDriftMs, setSyncDriftMs] = useState(0);

  // Per-layer overlay toggles (LOV-294 acceptance criteria)
  const [visibility, setVisibility] = useState<OverlayLayerVisibility>(
    overlays?.defaultVisibility ?? {
      fretboard: true,
      hand: true,
      chord: true,
      pitchTrace: true,
    },
  );

  // Live HUD summary for screen readers & telemetry pills
  const [hudState, setHudState] = useState<{
    activeChordSymbol: string | null;
    handPositionFret: number | null;
    currentNoteName: string | null;
    currentCentsError: number | null;
  }>({
    activeChordSymbol: null,
    handPositionFret: null,
    currentNoteName: null,
    currentCentsError: null,
  });

  // Offline tracking & optional AI refinement state
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeProgress, setAnalyzeProgress] = useState(0);
  const [analyzeStage, setAnalyzeStage] = useState<string | null>(null);
  const [aiCostEstimate, setAiCostEstimate] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Fretboard quick calibration state
  const [calStartFret, setCalStartFret] = useState(
    overlays?.fretboard?.visibleFretStart ?? 0,
  );
  const [calEndFret, setCalEndFret] = useState(
    overlays?.fretboard?.visibleFretEnd ?? 12,
  );
  const [calTopY, setCalTopY] = useState(
    overlays?.fretboard?.quad.nutTop.y ?? 0.34,
  );
  const [calBotY, setCalBotY] = useState(
    overlays?.fretboard?.quad.nutBottom.y ?? 0.68,
  );

  // Sync refs for smooth 60 fps rAF loop without re-subscribing
  const stateRef = useRef({
    isPlaying,
    speedPercent,
    loopEnabled,
    loopStart,
    loopEnd,
    visibility,
    overlays,
    sync,
    hasAudioTrack,
    duration,
  });
  stateRef.current = {
    isPlaying,
    speedPercent,
    loopEnabled,
    loopStart,
    loopEnd,
    visibility,
    overlays,
    sync,
    hasAudioTrack,
    duration,
  };

  const prevVideoIdRef = useRef<string | null>(null);

  // Reset playback & status ONLY when switching to a different video ID
  useEffect(() => {
    if (prevVideoIdRef.current === video.id) return;
    prevVideoIdRef.current = video.id;

    setIsPlaying(false);
    setCurrentTime(0);
    setSyncDriftMs(0);
    setStatusMessage(null);
    setErrorMessage(null);
    const nextDur = Math.max(0.5, stateRef.current.overlays?.sync.durationSeconds ?? 4);
    setDuration(nextDur);
    setLoopStart(0);
    setLoopEnd(Number(Math.min(nextDur, Math.max(1, nextDur * 0.8)).toFixed(2)));
    setLoopEnabled(false);
    setVisibility(
      stateRef.current.overlays?.defaultVisibility ?? {
        fretboard: true,
        hand: true,
        chord: true,
        pitchTrace: true,
      },
    );
  }, [video.id]);

  // Keep calibration controls synchronized when fretboard geometry updates (without wiping status messages)
  useEffect(() => {
    const fb = overlays?.fretboard;
    if (!fb) return;
    setCalStartFret(fb.visibleFretStart);
    setCalEndFret(fb.visibleFretEnd);
    setCalTopY(fb.quad.nutTop.y);
    setCalBotY(fb.quad.nutBottom.y);
  }, [overlays?.fretboard]);

  // Fetch pre-flight AI refinement cost estimate
  useEffect(() => {
    let active = true;
    fetch("/api/ai/estimate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "video_overlay",
        durationSeconds: sync.durationSeconds || 4,
        frameCount: overlays?.frames.length || 24,
        keyframeCount: 4,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { estimate?: { estimatedCostUsd: number } } | null) => {
        if (!active || !data?.estimate) return;
        setAiCostEstimate(formatUsdCost(data.estimate.estimatedCostUsd));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [video.id, sync.durationSeconds, overlays?.frames.length]);

  // Load linked dry-DI audio + optional backing song audio into a dedicated Web Audio playback engine
  useEffect(() => {
    let cancelled = false;
    const engine = new StudioPlaybackEngine();
    audioEngineRef.current = engine;
    setHasAudioTrack(false);
    setHasBackingTrack(false);

    const loadAudioTracks = async () => {
      const tracks: PlaybackTrackSource[] = [];

      if (video.audioUrl) {
        try {
          const res = await fetch(video.audioUrl, { cache: "no-store" });
          if (res.ok) {
            const buf = await decodeAudioArrayBuffer(await res.arrayBuffer());
            tracks.push({
              id: "di-take",
              name: "Dry DI Take",
              buffer: buf,
              offsetSeconds: sync.audioStartOffsetSeconds,
              gain: 1.0,
            });
          }
        } catch {
          // Proceed video-only if audio decode fails
        }
      }

      if (sync.songId) {
        try {
          const songRes = await fetch(`/api/songs/${sync.songId}/audio`, {
            cache: "no-store",
          });
          if (songRes.ok) {
            const songBuf = await decodeAudioArrayBuffer(
              await songRes.arrayBuffer(),
            );
            tracks.push({
              id: "backing-song",
              name: "Backing Song",
              buffer: songBuf,
              offsetSeconds: 0,
              gain: 0.75,
            });
          }
        } catch {
          // Backing track is optional
        }
      }

      if (cancelled || tracks.length === 0) return;
      try {
        await engine.loadTracks(tracks);
        if (cancelled) {
          engine.disposeTracks();
          return;
        }
        setHasAudioTrack(true);
        setHasBackingTrack(tracks.some((t) => t.id === "backing-song"));
      } catch {
        // Fallback cleanly to video clock
      }
    };

    void loadAudioTracks();

    return () => {
      cancelled = true;
      engine.disposeTracks();
      if (audioEngineRef.current === engine) {
        audioEngineRef.current = null;
      }
    };
  }, [video.id, video.audioUrl, sync.songId, sync.audioStartOffsetSeconds]);

  // Sync gain & mute into audio engine
  useEffect(() => {
    const engine = audioEngineRef.current;
    if (!engine || !hasAudioTrack) return;
    engine.setTrackMix("di-take", { gain: audioMuted ? 0 : diGain, muted: audioMuted });
    if (hasBackingTrack) {
      engine.setTrackMix("backing-song", {
        gain: audioMuted ? 0 : backingGain,
        muted: audioMuted,
      });
    }
  }, [audioMuted, diGain, backingGain, hasAudioTrack, hasBackingTrack]);

  // Keep speed synchronized across Web Audio engine and HTMLVideoElement (50%–100%)
  useEffect(() => {
    const ratio = clampVideoPlaybackSpeed(speedPercent / 100);
    const engine = audioEngineRef.current;
    if (engine && hasAudioTrack) {
      engine.setSpeedPercent(Math.round(ratio * 100));
    }
    if (videoElRef.current) {
      videoElRef.current.playbackRate = ratio;
    }
  }, [speedPercent, hasAudioTrack]);

  // Keep A/B loop synchronized on Web Audio engine
  useEffect(() => {
    const engine = audioEngineRef.current;
    if (!engine || !hasAudioTrack) return;
    const audioLoopStart = computeAudioTimeFromVideoTime({
      videoTimeSeconds: loopStart,
      sync,
    });
    const audioLoopEnd = computeAudioTimeFromVideoTime({
      videoTimeSeconds: loopEnd,
      sync,
    });
    engine.setLoop({
      enabled: loopEnabled,
      startSeconds: audioLoopStart,
      endSeconds: audioLoopEnd,
    });
  }, [loopEnabled, loopStart, loopEnd, hasAudioTrack, sync]);

  const drawOverlaysAt = useCallback((videoTimeSec: number, driftMs = 0) => {
    const canvas = canvasElRef.current;
    if (!canvas) return;
    const summary = renderVideoOverlaysToCanvas({
      canvas,
      overlayData: stateRef.current.overlays,
      videoTimeSec,
      visibility: stateRef.current.visibility,
      syncDriftMs: driftMs,
    });
    setHudState((prev) =>
      prev.activeChordSymbol === summary.activeChordSymbol &&
      prev.handPositionFret === summary.handPositionFret &&
      prev.currentNoteName === summary.currentNoteName &&
      prev.currentCentsError === summary.currentCentsError
        ? prev
        : summary,
    );
  }, []);

  // Re-render overlay immediately whenever visibility, overlays, or scrubbed time changes while paused
  useEffect(() => {
    drawOverlaysAt(currentTime, syncDriftMs);
  }, [visibility, overlays, currentTime, drawOverlaysAt, syncDriftMs]);

  // Main 60 fps synchronized playback + drift correction + Canvas overlay loop
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    const tick = () => {
      const s = stateRef.current;
      const vid = videoElRef.current;
      const engine = audioEngineRef.current;
      const speedRatio = clampVideoPlaybackSpeed(s.speedPercent / 100);

      let activeVideoTime = vid?.currentTime ?? 0;
      let measuredDriftMs = 0;

      if (s.hasAudioTrack && engine && engine.isCurrentlyPlaying()) {
        const audioTimeSec = engine.getPlaybackTimeSeconds();
        const didAudioWrap =
          s.loopEnabled && audioTimeSec + 0.12 < lastAudioTimeRef.current;
        lastAudioTimeRef.current = audioTimeSec;

        const expectedVideoTime = computeExpectedVideoTime({
          audioTimeSeconds: audioTimeSec,
          sync: { ...s.sync, durationSeconds: s.duration },
        });

        // Handle end of video clip when not looping
        if (!s.loopEnabled && expectedVideoTime >= s.duration - 0.03) {
          engine.pause();
          vid?.pause();
          setIsPlaying(false);
          setCurrentTime(s.duration);
          drawOverlaysAt(s.duration, 0);
          return;
        }

        if (vid) {
          const driftEval = evaluateVideoAudioDrift({
            actualVideoTimeSec: vid.currentTime,
            expectedVideoTimeSec: expectedVideoTime,
            baseSpeedRatio: speedRatio,
            forceResync: didAudioWrap,
          });
          measuredDriftMs = driftEval.driftMs;

          if (driftEval.needsHardSeek) {
            vid.currentTime = driftEval.targetVideoTimeSec;
            vid.playbackRate = speedRatio;
          } else {
            vid.playbackRate = driftEval.recommendedPlaybackRate;
          }
          if (vid.paused) {
            void vid.play().catch(() => undefined);
          }
        }
        activeVideoTime = expectedVideoTime;
      } else if (vid) {
        // Video-only fallback clock with identical A/B loop wrapping & 50%–100% speed
        vid.playbackRate = speedRatio;
        const wrapped = computeLoopWrappedTime({
          timeSeconds: vid.currentTime,
          loopEnabled: s.loopEnabled,
          loopStartSeconds: s.loopStart,
          loopEndSeconds: s.loopEnd,
        });
        if (wrapped.didWrap) {
          vid.currentTime = wrapped.wrappedTimeSeconds;
        }
        activeVideoTime = wrapped.wrappedTimeSeconds;
        if (!s.loopEnabled && (vid.ended || activeVideoTime >= s.duration - 0.03)) {
          vid.pause();
          setIsPlaying(false);
        }
      }

      setCurrentTime(activeVideoTime);
      setSyncDriftMs(measuredDriftMs);
      drawOverlaysAt(activeVideoTime, measuredDriftMs);
      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying, drawOverlaysAt]);

  const handleTogglePlay = async () => {
    const vid = videoElRef.current;
    const engine = audioEngineRef.current;
    if (!vid) return;

    if (isPlaying) {
      vid.pause();
      engine?.pause();
      setIsPlaying(false);
      return;
    }

    const startVideoTime =
      loopEnabled && (currentTime < loopStart || currentTime >= loopEnd)
        ? loopStart
        : currentTime >= duration - 0.05
          ? 0
          : currentTime;

    const speedRatio = clampVideoPlaybackSpeed(speedPercent / 100);
    vid.currentTime = startVideoTime;
    vid.playbackRate = speedRatio;
    vid.muted = hasAudioTrack; // Mute container track when synchronized Web Audio DI/stems are active

    if (hasAudioTrack && engine) {
      const startAudioTime = computeAudioTimeFromVideoTime({
        videoTimeSeconds: startVideoTime,
        sync,
      });
      lastAudioTimeRef.current = startAudioTime;
      engine.setSpeedPercent(Math.round(speedRatio * 100));
      await engine.play(startAudioTime);
    }

    try {
      await vid.play();
    } catch {
      // Allow synced timer/canvas playback even if headless autoplay blocks media element
    }
    setCurrentTime(startVideoTime);
    setIsPlaying(true);
  };

  const handleSeek = (nextVideoTime: number) => {
    const clamped = Math.max(0, Math.min(duration, nextVideoTime));
    setCurrentTime(clamped);
    if (videoElRef.current) {
      videoElRef.current.currentTime = clamped;
    }
    if (hasAudioTrack && audioEngineRef.current) {
      const audioTime = computeAudioTimeFromVideoTime({
        videoTimeSeconds: clamped,
        sync,
      });
      lastAudioTimeRef.current = audioTime;
      audioEngineRef.current.seek(audioTime);
    }
    drawOverlaysAt(clamped, 0);
  };

  const toggleLayer = (key: keyof OverlayLayerVisibility) => {
    setVisibility((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleRunOfflineAnalysis = async (useAIRefinement: boolean) => {
    setIsAnalyzing(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setAnalyzeProgress(5);
    setAnalyzeStage(
      useAIRefinement
        ? "Extracting fretboard frames + keyframes for AI refinement..."
        : "Running offline MediaPipe/CV fretboard & hand tracking...",
    );

    try {
      let clientFrames = undefined;
      let detectedFretboard = undefined;
      let keyframes = undefined;

      try {
        const tracked = await runOfflineBrowserVideoTracking({
          mediaUrl: video.mediaUrl,
          durationHintSeconds: duration,
          captureKeyframes: useAIRefinement,
          onProgress: (pct, stage) => {
            setAnalyzeProgress(Math.min(82, pct));
            setAnalyzeStage(stage);
          },
        });
        clientFrames = tracked.frames;
        detectedFretboard = tracked.fretboard;
        keyframes = tracked.keyframes;
      } catch {
        // Proceed with server-side ML worker / DI-assisted offline tracking if browser video decode is unavailable
        setAnalyzeStage("Running server-side offline tracking & DI pitch fusion...");
      }

      setAnalyzeProgress(88);
      setAnalyzeStage(
        useAIRefinement
          ? "Fusing DI pitch/chords & running AIProvider refinement..."
          : "Fusing DI pitch contour & chord detections...",
      );

      const res = await fetch(`/api/videos/${video.id}/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fretboard: detectedFretboard,
          clientFrames,
          useAIRefinement,
          keyframes,
        }),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || "Offline video overlay analysis failed");
      }

      const data = (await res.json()) as {
        video: EnrichedVideoRecordingItem;
        aiRefinement: {
          provider: string;
          model: string;
          costEstimateUsd: number;
          summary: string;
        } | null;
        stats: {
          frameCount: number;
          handDetectedFrames: number;
          chordCount: number;
          pitchPointCount: number;
          trackingBackend: string;
        };
      };

      onVideoUpdated(data.video);
      setAnalyzeProgress(100);
      setStatusMessage(
        data.aiRefinement
          ? `AI-refined overlays saved (${data.aiRefinement.provider}:${data.aiRefinement.model} · ${formatUsdCost(data.aiRefinement.costEstimateUsd)}) — ${data.stats.frameCount} frames, ${data.stats.chordCount} chords.`
          : `Offline tracking complete (${data.stats.trackingBackend}) — ${data.stats.frameCount} tracked frames, ${data.stats.chordCount} chords, ${data.stats.pitchPointCount} DI pitch points.`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to analyze practice video",
      );
    } finally {
      setIsAnalyzing(false);
      setAnalyzeStage(null);
    }
  };

  const handleSaveCalibration = async () => {
    const startF = Math.max(0, Math.min(20, calStartFret));
    const endF = Math.max(startF + 1, Math.min(24, calEndFret));
    const quad = {
      nutTop: { x: overlays?.fretboard?.quad.nutTop.x ?? 0.08, y: calTopY },
      nutBottom: { x: overlays?.fretboard?.quad.nutBottom.x ?? 0.08, y: calBotY },
      bridgeTop: {
        x: overlays?.fretboard?.quad.bridgeTop.x ?? 0.92,
        y: Math.max(0.05, calTopY - 0.02),
      },
      bridgeBottom: {
        x: overlays?.fretboard?.quad.bridgeBottom.x ?? 0.92,
        y: Math.min(0.95, calBotY + 0.02),
      },
    };
    const nextFretboard = buildFretboardGeometryFromQuad(quad, {
      visibleFretStart: startF,
      visibleFretEnd: endF,
      confidence: 0.95,
      source: "manual_calibration",
    });

    const res = await fetch(`/api/videos/${video.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fretboard: nextFretboard,
        defaultVisibility: visibility,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { video: EnrichedVideoRecordingItem };
      onVideoUpdated(data.video);
      setStatusMessage(
        `Saved fretboard calibration (frets ${startF}–${endF}) to VideoRecording.`,
      );
    }
  };

  const loopStartPct = duration > 0 ? (loopStart / duration) * 100 : 0;
  const loopWidthPct =
    duration > 0 ? Math.max(1, ((loopEnd - loopStart) / duration) * 100) : 0;

  const overlaySummaryText = useMemo(() => {
    const parts: string[] = [];
    if (hudState.activeChordSymbol) parts.push(`Chord ${hudState.activeChordSymbol}`);
    if (hudState.handPositionFret !== null) {
      parts.push(`Fretting hand at fret ${hudState.handPositionFret}`);
    }
    if (hudState.currentNoteName) {
      const cents =
        hudState.currentCentsError !== null
          ? ` (${hudState.currentCentsError >= 0 ? "+" : ""}${hudState.currentCentsError.toFixed(1)} cents)`
          : "";
      parts.push(`DI pitch ${hudState.currentNoteName}${cents}`);
    }
    return parts.length > 0
      ? parts.join(", ")
      : "No active overlay telemetry at current playhead";
  }, [hudState]);

  return (
    <section
      aria-label="Synchronized video practice review"
      data-testid="video-review-player"
      className="flex flex-col gap-4 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Header & Analysis Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="m-0 text-sm font-semibold">
            Synchronized Video &amp; Overlay Review
          </h2>
          <p
            className="m-0 mt-0.5 font-mono text-[11px] tabular-nums"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            {sync.cameraLabel} · {duration.toFixed(1)}s ·{" "}
            {overlays?.analysisStatus === "completed"
              ? `${overlays.frames.length} tracked frames (${overlays.trackingBackend ?? "cv"})`
              : "Tracking pending"}
            {hasAudioTrack ? " · Synced DI Audio" : " · Video Only"}
            {hasBackingTrack ? " + Backing" : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isAnalyzing}
            onClick={() => void handleRunOfflineAnalysis(false)}
            data-testid="analyze-video-overlays-btn"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-accent-soft)",
              border: "1px solid var(--studio-accent)",
              color: "var(--studio-accent)",
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-3.5 w-3.5 ${isAnalyzing ? "animate-spin" : ""}`}
            />
            <span>Analyze Overlays (Offline)</span>
          </button>

          <button
            type="button"
            disabled={isAnalyzing}
            onClick={() => void handleRunOfflineAnalysis(true)}
            data-testid="refine-video-overlays-ai-btn"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              Refine with AI{aiCostEstimate ? ` (${aiCostEstimate})` : ""}
            </span>
          </button>
        </div>
      </div>

      {/* Offline analysis progress */}
      {isAnalyzing ? (
        <div
          className="flex flex-col gap-1.5 rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span>{analyzeStage ?? "Analyzing practice video..."}</span>
            <span className="font-mono tabular-nums">{analyzeProgress}%</span>
          </div>
          <progress
            value={analyzeProgress}
            max={100}
            aria-label="Offline video tracking progress"
            className="h-1.5 w-full overflow-hidden rounded-full"
          />
        </div>
      ) : null}

      {/* Synchronized Video + 60fps Canvas Overlay Stage */}
      <figure className="m-0 flex flex-col gap-2">
        <div
          className="relative aspect-video w-full overflow-hidden rounded-lg"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border-strong)",
          }}
        >
          <video
            ref={videoElRef}
            src={video.mediaUrl}
            width={960}
            height={540}
            playsInline
            preload="auto"
            muted={hasAudioTrack || audioMuted}
            data-testid="review-video-element"
            onLoadedMetadata={(e) => {
              const el = e.currentTarget;
              if (Number.isFinite(el.duration) && el.duration > 0.1 && el.duration < 3600) {
                setDuration(Number(el.duration.toFixed(3)));
                setLoopEnd((prev) =>
                  prev > el.duration || prev <= loopStart
                    ? Number(el.duration.toFixed(2))
                    : prev,
                );
              }
              drawOverlaysAt(0, 0);
            }}
            className="h-full w-full object-contain"
          />

          {/* 60 fps Synchronized Canvas Overlay Layer */}
          <canvas
            ref={canvasElRef}
            width={960}
            height={540}
            data-testid="video-overlay-canvas"
            aria-label={`Synchronized fretboard overlay: ${overlaySummaryText}`}
            className="pointer-events-none absolute inset-0 h-full w-full"
          />
        </div>

        <figcaption
          className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          <span
            data-testid="video-overlay-live-hud"
            className="font-mono tabular-nums"
          >
            {hudState.activeChordSymbol
              ? `Chord: ${hudState.activeChordSymbol}`
              : "Chord: —"}{" "}
            ·{" "}
            {hudState.handPositionFret !== null
              ? `Hand: Fret ${hudState.handPositionFret}`
              : "Hand: —"}{" "}
            ·{" "}
            {hudState.currentNoteName
              ? `Pitch: ${hudState.currentNoteName} (${
                  hudState.currentCentsError !== null
                    ? `${hudState.currentCentsError >= 0 ? "+" : ""}${hudState.currentCentsError.toFixed(1)}¢`
                    : "0¢"
                })`
              : "Pitch: —"}
          </span>
          <span
            data-testid="video-sync-telemetry"
            className="font-mono tabular-nums"
            style={{
              color:
                Math.abs(syncDriftMs) <= 25
                  ? "var(--studio-success)"
                  : "var(--studio-warning)",
            }}
          >
            Sync drift: {syncDriftMs >= 0 ? "+" : ""}
            {syncDriftMs.toFixed(1)} ms · Speed: {speedPercent}%
            {loopEnabled
              ? ` · Loop ${formatPreciseTimecode(loopStart)}–${formatPreciseTimecode(loopEnd)}`
              : ""}
          </span>
        </figcaption>
      </figure>

      {/* Overlay Layer Visibility Toggles (LOV-294) */}
      <div
        role="group"
        aria-label="Overlay layer visibility"
        data-testid="overlay-layer-toggles"
        className="flex flex-wrap items-center gap-2"
      >
        <span
          className="text-xs font-medium"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          Overlay layers:
        </span>
        {(
          [
            { key: "chord", label: "Chord Label", icon: Music2 },
            { key: "hand", label: "Fretting Hand & Fingers", icon: Hand },
            { key: "pitchTrace", label: "DI Pitch Trace", icon: Activity },
            { key: "fretboard", label: "Fretboard Grid", icon: Grid },
          ] as const
        ).map(({ key, label, icon: Icon }) => {
          const active = visibility[key];
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              data-testid={`overlay-toggle-${key}`}
              onClick={() => toggleLayer(key)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor: active
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-rail)",
                border: `1px solid ${
                  active ? "var(--studio-accent)" : "var(--studio-border)"
                }`,
                color: active
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-muted)",
              }}
            >
              <Icon aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{label}</span>
              {active ? (
                <Eye aria-hidden="true" className="h-3 w-3 opacity-80" />
              ) : (
                <EyeOff aria-hidden="true" className="h-3 w-3 opacity-60" />
              )}
            </button>
          );
        })}
      </div>

      {/* Synchronized Transport Controls: Play/Pause, Scrubber, 50%–100% Speed, A/B Looping */}
      <div
        className="flex flex-col gap-3 rounded-lg p-3"
        style={{
          backgroundColor: "var(--studio-rail)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void handleTogglePlay()}
            aria-label={isPlaying ? "Pause video review" : "Play video review"}
            aria-pressed={isPlaying}
            data-testid="video-review-play-btn"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            {isPlaying ? (
              <Pause aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Play aria-hidden="true" className="ml-0.5 h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => handleSeek(loopEnabled ? loopStart : 0)}
            aria-label="Restart from start or loop A"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
          </button>

          <span
            data-testid="video-review-time"
            className="w-14 shrink-0 text-right font-mono text-xs tabular-nums"
          >
            {formatPreciseTimecode(currentTime)}
          </span>

          <div className="relative flex flex-1 items-center">
            {loopEnabled ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 h-2.5 -translate-y-1/2 rounded-full"
                style={{
                  left: `${loopStartPct}%`,
                  width: `${loopWidthPct}%`,
                  backgroundColor: "var(--studio-accent)",
                  opacity: 0.35,
                }}
              />
            ) : null}
            <input
              type="range"
              aria-label="Video review playhead"
              data-testid="video-review-scrubber"
              min={0}
              max={duration}
              step={0.05}
              value={Number(currentTime.toFixed(2))}
              onChange={(e) => handleSeek(Number(e.target.value))}
              className="studio-range relative z-10"
              style={rangeStyle(currentTime, 0, duration)}
            />
          </div>

          <span
            className="w-14 shrink-0 font-mono text-xs tabular-nums"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            {formatPreciseTimecode(duration)}
          </span>

          <button
            type="button"
            onClick={() => setAudioMuted((m) => !m)}
            aria-label={audioMuted ? "Unmute audio" : "Mute audio"}
            aria-pressed={audioMuted}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: audioMuted
                ? "var(--studio-danger)"
                : "var(--studio-ink-secondary)",
            }}
          >
            {audioMuted ? (
              <VolumeX aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Volume2 aria-hidden="true" className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Speed (50%–100%) + A/B Loop Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Speed:
            </span>
            {SPEED_PRESETS.map((pct) => {
              const active = speedPercent === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  aria-pressed={active}
                  data-testid={`video-speed-${pct}`}
                  onClick={() => setSpeedPercent(pct)}
                  className="h-7 rounded-md px-2 font-mono text-xs tabular-nums"
                  style={{
                    backgroundColor: active
                      ? "var(--studio-primary)"
                      : "var(--studio-surface)",
                    border: `1px solid ${
                      active ? "var(--studio-primary)" : "var(--studio-border)"
                    }`,
                    color: active
                      ? "var(--studio-primary-fg)"
                      : "var(--studio-ink-secondary)",
                  }}
                >
                  {pct}%
                </button>
              );
            })}
            <label htmlFor="video-speed-slider" className="sr-only">
              Fine playback speed (50% to 100%)
            </label>
            <input
              id="video-speed-slider"
              data-testid="video-speed-slider"
              type="range"
              min={50}
              max={100}
              step={5}
              value={speedPercent}
              onChange={(e) => setSpeedPercent(Number(e.target.value))}
              className="studio-range ml-1 w-24"
              style={rangeStyle(speedPercent, 50, 100)}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={loopEnabled}
              data-testid="video-loop-toggle"
              onClick={() => setLoopEnabled((v) => !v)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: loopEnabled
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-surface)",
                border: `1px solid ${
                  loopEnabled ? "var(--studio-accent)" : "var(--studio-border)"
                }`,
                color: loopEnabled
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              <Repeat aria-hidden="true" className="h-3.5 w-3.5" />
              <span>A/B Loop</span>
            </button>

            <button
              type="button"
              data-testid="video-loop-set-a"
              onClick={() => {
                const nextA = Number(
                  Math.max(0, Math.min(currentTime, duration - 0.25)).toFixed(2),
                );
                setLoopStart(nextA);
                if (loopEnd <= nextA + 0.25) {
                  setLoopEnd(Number(Math.min(duration, nextA + 2).toFixed(2)));
                }
              }}
              className="h-7 rounded-md px-2 font-mono text-[11px] tabular-nums"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              A: {formatPreciseTimecode(loopStart)}
            </button>

            <button
              type="button"
              data-testid="video-loop-set-b"
              onClick={() => {
                const nextB = Number(
                  Math.max(loopStart + 0.25, Math.min(duration, currentTime)).toFixed(
                    2,
                  ),
                );
                setLoopEnd(nextB);
              }}
              className="h-7 rounded-md px-2 font-mono text-[11px] tabular-nums"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              B: {formatPreciseTimecode(loopEnd)}
            </button>
          </div>
        </div>

        {/* Optional Audio Mix sliders when DI / Backing Audio are attached */}
        {hasAudioTrack ? (
          <div
            className="flex flex-wrap items-center gap-4 pt-2 text-xs"
            style={{ borderTop: "1px solid var(--studio-border)" }}
          >
            <div className="flex items-center gap-2">
              <label
                htmlFor="video-di-gain"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                DI Take
              </label>
              <input
                id="video-di-gain"
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={diGain}
                onChange={(e) => setDiGain(Number(e.target.value))}
                className="studio-range w-24"
                style={rangeStyle(diGain, 0, 1.5)}
              />
            </div>
            {hasBackingTrack ? (
              <div className="flex items-center gap-2">
                <label
                  htmlFor="video-backing-gain"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Backing
                </label>
                <input
                  id="video-backing-gain"
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={backingGain}
                  onChange={(e) => setBackingGain(Number(e.target.value))}
                  className="studio-range w-24"
                  style={rangeStyle(backingGain, 0, 1.5)}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Status / Error banners */}
      {statusMessage ? (
        <div
          role="status"
          data-testid="video-review-status"
          className="rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-success)",
            color: "var(--studio-success)",
          }}
        >
          {statusMessage}
        </div>
      ) : null}
      {errorMessage ? (
        <div
          role="alert"
          className="rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-danger)",
          }}
        >
          {errorMessage}
        </div>
      ) : null}

      {/* AI Refinement Summary Card if applied */}
      {overlays?.aiRefinement?.applied ? (
        <div
          data-testid="video-ai-refinement-badge"
          className="rounded-lg px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border-strong)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className="font-semibold"
              style={{ color: "var(--studio-primary-text)" }}
            >
              AI Overlay Refinement ({overlays.aiRefinement.provider}:
              {overlays.aiRefinement.model})
            </span>
            <span
              className="font-mono text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Logged {formatUsdCost(overlays.aiRefinement.costEstimateUsd)} ·{" "}
              {overlays.aiRefinement.adjustedFrameCount} adjusted frames
            </span>
          </div>
          <p
            className="m-0 mt-1"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            {overlays.aiRefinement.summary}
          </p>
        </div>
      ) : null}

      {/* Detected Chord Timeline Chips */}
      {overlays && overlays.chords.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="text-xs font-medium"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Chords:
          </span>
          {overlays.chords.map((chord, idx) => (
            <button
              key={`${chord.symbol}-${idx}`}
              type="button"
              onClick={() => handleSeek(chord.startTimeSec)}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[11px] tabular-nums"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              <span className="font-semibold">{chord.symbol}</span>
              <span style={{ color: "var(--studio-ink-muted)" }}>
                {chord.startTimeSec.toFixed(1)}s–{chord.endTimeSec.toFixed(1)}s
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {/* Fretboard Geometry Quick Calibration Disclosure */}
      <details
        className="rounded-lg px-3.5 py-2.5 text-xs"
        style={{
          backgroundColor: "var(--studio-rail)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <summary className="flex cursor-pointer items-center gap-2 font-medium">
          <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Fretboard Alignment &amp; Span Calibration</span>
        </summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="cal-start-fret" style={{ color: "var(--studio-ink-muted)" }}>
              Start Fret
            </label>
            <input
              id="cal-start-fret"
              type="number"
              min={0}
              max={20}
              value={calStartFret}
              onChange={(e) => setCalStartFret(Number(e.target.value))}
              className="h-8 rounded-md px-2 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="cal-end-fret" style={{ color: "var(--studio-ink-muted)" }}>
              End Fret
            </label>
            <input
              id="cal-end-fret"
              type="number"
              min={1}
              max={24}
              value={calEndFret}
              onChange={(e) => setCalEndFret(Number(e.target.value))}
              className="h-8 rounded-md px-2 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="cal-top-y" style={{ color: "var(--studio-ink-muted)" }}>
              Neck Top ({Math.round(calTopY * 100)}%)
            </label>
            <input
              id="cal-top-y"
              type="range"
              min={0.1}
              max={0.55}
              step={0.01}
              value={calTopY}
              onChange={(e) => setCalTopY(Number(e.target.value))}
              className="studio-range"
              style={rangeStyle(calTopY, 0.1, 0.55)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="cal-bot-y" style={{ color: "var(--studio-ink-muted)" }}>
              Neck Bottom ({Math.round(calBotY * 100)}%)
            </label>
            <input
              id="cal-bot-y"
              type="range"
              min={0.45}
              max={0.9}
              step={0.01}
              value={calBotY}
              onChange={(e) => setCalBotY(Number(e.target.value))}
              className="studio-range"
              style={rangeStyle(calBotY, 0.45, 0.9)}
            />
          </div>
        </div>
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={() => void handleSaveCalibration()}
            className="h-8 rounded-md px-3 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-surface-hover)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            Save Calibration
          </button>
        </div>
      </details>
    </section>
  );
}
