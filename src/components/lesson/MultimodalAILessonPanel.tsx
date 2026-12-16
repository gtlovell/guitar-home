"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Camera,
  CheckCircle2,
  Coins,
  Database,
  Sparkles,
  Wand2,
} from "lucide-react";
import {
  GUITAR_TUNING_PRESETS,
  formatUsdCost,
  type AIJobCostEstimate,
  type ApprovedAIProvider,
  type Attempt,
  type CrossValidationStats,
  type LessonDocument,
  type LessonEditHistory,
  type Song,
  type Stem,
  type TranscriptionAudioSource,
} from "@/core";

interface GeneratedLessonPayload {
  lesson: LessonDocument;
  history: LessonEditHistory;
  isDemo: boolean;
}

interface MultimodalApiResult extends GeneratedLessonPayload {
  cached: boolean;
  cacheKey: string;
  provider: ApprovedAIProvider;
  model: string;
  executionMode: "live-api" | "dsp-simulated" | "cache";
  audioSourceUsed: TranscriptionAudioSource;
  chunkCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  validationStats: CrossValidationStats;
}

interface VideoFrameDraft {
  timeSec: number;
  dataBase64: string;
  mimeType: "image/jpeg" | "image/png";
  fileName: string;
}

export interface MultimodalAILessonPanelProps {
  activeSong: Song | null;
  stems?: readonly Stem[];
  takes?: readonly Attempt[];
  onLessonGenerated: (record: GeneratedLessonPayload) => void;
  onUsageLogged?: () => void;
}

export function MultimodalAILessonPanel({
  activeSong,
  stems = [],
  takes = [],
  onLessonGenerated,
  onUsageLogged,
}: MultimodalAILessonPanelProps) {
  const guitarStem = useMemo(
    () => stems.find((s) => s.kind === "guitar") ?? null,
    [stems],
  );
  const audioTakes = useMemo(
    () => takes.filter((t) => Boolean(t.recording_path)),
    [takes],
  );

  const [audioSource, setAudioSource] = useState<TranscriptionAudioSource>(
    guitarStem ? "guitar_stem" : "song_mix",
  );
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>("");
  const [tuningPresetId, setTuningPresetId] = useState<string>("standard");
  const [capo, setCapo] = useState<number>(0);
  const [startSec, setStartSec] = useState<string>("0");
  const [endSec, setEndSec] = useState<string>("");
  const [forceRefresh, setForceRefresh] = useState<boolean>(false);
  const [videoFrames, setVideoFrames] = useState<VideoFrameDraft[]>([]);

  const [estimate, setEstimate] = useState<AIJobCostEstimate | null>(null);
  const [providerConfigured, setProviderConfigured] = useState<boolean>(false);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<MultimodalApiResult | null>(null);

  useEffect(() => {
    if (guitarStem) {
      setAudioSource((prev) => (prev === "attempt" ? prev : "guitar_stem"));
    } else if (audioSource === "guitar_stem") {
      setAudioSource("song_mix");
    }
  }, [guitarStem, audioSource]);

  useEffect(() => {
    if (audioTakes.length > 0 && !audioTakes.some((t) => t.id === selectedAttemptId)) {
      setSelectedAttemptId(audioTakes[0]!.id);
    } else if (audioTakes.length === 0) {
      setSelectedAttemptId("");
      if (audioSource === "attempt") {
        setAudioSource(guitarStem ? "guitar_stem" : "song_mix");
      }
    }
  }, [audioTakes, selectedAttemptId, audioSource, guitarStem]);

  const activeSongId = activeSong?.id ?? null;
  const activeSongDuration = activeSong?.duration ?? 0;

  useEffect(() => {
    setLastResult(null);
    setErrorText(null);
    setStartSec("0");
    setEndSec(
      activeSongId ? String(Math.min(20, Math.ceil(activeSongDuration || 8))) : "",
    );
    setVideoFrames([]);
  }, [activeSongId, activeSongDuration]);

  const effectiveDuration = useMemo(() => {
    if (!activeSong) return 8;
    const s = Math.max(0, Number(startSec) || 0);
    const e = Number(endSec) > s ? Number(endSec) : activeSong.duration || 8;
    return Math.max(0.5, e - s);
  }, [activeSong, startSec, endSec]);

  // Refresh pre-flight estimated job cost before running
  const refreshEstimate = useCallback(async () => {
    if (!activeSong) return;
    try {
      const res = await fetch("/api/ai/estimate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "multimodal_lesson",
          durationSeconds: effectiveDuration,
          videoFrameCount: videoFrames.length,
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        estimate: AIJobCostEstimate;
        providerConfigured: boolean;
      };
      setEstimate(data.estimate);
      setProviderConfigured(data.providerConfigured);
    } catch {
      // Ignore transient estimate errors
    }
  }, [activeSong, effectiveDuration, videoFrames.length]);

  useEffect(() => {
    void refreshEstimate();
  }, [refreshEstimate]);

  const handleVideoFrameUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const files = Array.from(e.target.files ?? []).slice(0, 4);
    if (files.length === 0) return;

    const loaded: VideoFrameDraft[] = [];
    const baseStart = Math.max(0, Number(startSec) || 0);

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]!;
      const mime: "image/jpeg" | "image/png" =
        file.type === "image/png" ? "image/png" : "image/jpeg";
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = "";
      for (let b = 0; b < bytes.length; b += 1) {
        binary += String.fromCharCode(bytes[b]!);
      }
      loaded.push({
        timeSec: Number((baseStart + i * 2.0).toFixed(2)),
        dataBase64: btoa(binary),
        mimeType: mime,
        fileName: file.name,
      });
    }
    setVideoFrames(loaded);
  };

  const handleRunMultimodalAI = async () => {
    if (!activeSong || isGenerating) return;
    setIsGenerating(true);
    setErrorText(null);

    try {
      const selectedTuning =
        GUITAR_TUNING_PRESETS.find((p) => p.id === tuningPresetId)?.tuning ??
        GUITAR_TUNING_PRESETS[0]!.tuning;
      const parsedStart = Math.max(0, Number(startSec) || 0);
      const parsedEnd =
        endSec.trim().length > 0 && Number(endSec) > parsedStart
          ? Number(endSec)
          : undefined;

      const res = await fetch(`/api/songs/${activeSong.id}/ai-lesson`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: audioSource,
          attemptId: audioSource === "attempt" ? selectedAttemptId : null,
          tuning: [...selectedTuning],
          capo,
          startSec: parsedStart,
          endSec: parsedEnd,
          videoFrames: videoFrames.map((f) => ({
            timeSec: f.timeSec,
            dataBase64: f.dataBase64,
            mimeType: f.mimeType,
          })),
          forceRefresh,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as
        | MultimodalApiResult
        | { error?: string };

      if (!res.ok || !("lesson" in payload)) {
        throw new Error(
          ("error" in payload && payload.error) ||
            "Multimodal AI lesson generation failed",
        );
      }

      setLastResult(payload);
      onLessonGenerated({
        lesson: payload.lesson,
        history: payload.history,
        isDemo: false,
      });
      onUsageLogged?.();
    } catch (err) {
      setErrorText(
        err instanceof Error
          ? err.message
          : "Failed to generate multimodal AI lesson",
      );
    } finally {
      setIsGenerating(false);
    }
  };

  if (!activeSong) {
    return null;
  }

  return (
    <section
      aria-label="Multimodal AI Song-to-Lesson Generation"
      data-testid="multimodal-ai-lesson-panel"
      className="flex flex-col gap-3 rounded-lg p-3"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border-strong)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles
            aria-hidden="true"
            className="h-4 w-4"
            style={{ color: "var(--studio-primary-text)" }}
          />
          <h3 className="m-0 text-xs font-semibold">
            Multimodal AI Song-to-Lesson (DSP Cross-Validated)
          </h3>
          {estimate ? (
            <span
              data-testid="ai-lesson-cost-estimate"
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] tabular-nums"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-primary-text)",
              }}
            >
              <Coins aria-hidden="true" className="h-3 w-3" />
              Est. {formatUsdCost(estimate.estimatedCostUsd)} ·{" "}
              {estimate.provider}/{estimate.model} · {estimate.chunkCount} chunk
              {estimate.chunkCount === 1 ? "" : "s"} (≤20s)
              {!providerConfigured && estimate.provider !== "local"
                ? " · DSP mode"
                : ""}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Multimodal AI audio source"
            data-testid="ai-lesson-source-select"
            value={audioSource}
            disabled={isGenerating}
            onChange={(e) =>
              setAudioSource(e.target.value as TranscriptionAudioSource)
            }
            className="h-8 rounded-md px-2 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            <option value="guitar_stem" disabled={!guitarStem}>
              {guitarStem
                ? "Isolated Guitar Stem"
                : "Guitar Stem (Separate first)"}
            </option>
            <option value="song_mix">Full Song / Solo Clip</option>
            <option value="attempt" disabled={audioTakes.length === 0}>
              {audioTakes.length > 0
                ? `Recorded DI Take (${audioTakes.length})`
                : "Recorded DI Take (None)"}
            </option>
          </select>

          <button
            type="button"
            data-testid="generate-ai-lesson-btn"
            disabled={isGenerating}
            onClick={() => void handleRunMultimodalAI()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-accent)",
              color: "#09090b",
            }}
          >
            <Wand2 aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              {isGenerating ? "Analyzing with AI..." : "Generate AI Lesson"}
            </span>
          </button>
        </div>
      </div>

      {/* Passage Slice, Tuning, Video Frame & Cache Options */}
      <div className="flex flex-wrap items-end gap-3 text-[11px]">
        <label className="flex flex-col gap-1">
          <span style={{ color: "var(--studio-ink-muted)" }}>Start (s)</span>
          <input
            type="number"
            data-testid="ai-lesson-start-sec"
            min={0}
            step={0.5}
            value={startSec}
            onChange={(e) => setStartSec(e.target.value)}
            className="h-7 w-16 rounded px-2 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span style={{ color: "var(--studio-ink-muted)" }}>End (s)</span>
          <input
            type="number"
            data-testid="ai-lesson-end-sec"
            min={0.5}
            step={0.5}
            value={endSec}
            onChange={(e) => setEndSec(e.target.value)}
            placeholder="Full"
            className="h-7 w-16 rounded px-2 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span style={{ color: "var(--studio-ink-muted)" }}>Tuning</span>
          <select
            value={tuningPresetId}
            onChange={(e) => setTuningPresetId(e.target.value)}
            className="h-7 rounded px-2 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {GUITAR_TUNING_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span style={{ color: "var(--studio-ink-muted)" }}>Capo</span>
          <select
            value={capo}
            onChange={(e) => setCapo(Number(e.target.value))}
            className="h-7 rounded px-2 font-mono text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {Array.from({ length: 13 }, (_, idx) => (
              <option key={idx} value={idx}>
                {idx === 0 ? "None" : `Fret ${idx}`}
              </option>
            ))}
          </select>
        </label>

        <label
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded px-2.5 text-[11px]"
          style={{
            backgroundColor: "var(--studio-rail)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink-secondary)",
          }}
        >
          <Camera aria-hidden="true" className="h-3.5 w-3.5" />
          <span>
            {videoFrames.length > 0
              ? `${videoFrames.length} fretboard frame${videoFrames.length === 1 ? "" : "s"}`
              : "Add Video Frames (Optional)"}
          </span>
          <input
            type="file"
            accept="image/jpeg,image/png"
            multiple
            onChange={(e) => void handleVideoFrameUpload(e)}
            className="sr-only"
          />
        </label>

        <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 text-[11px]">
          <input
            type="checkbox"
            data-testid="ai-lesson-force-refresh"
            checked={forceRefresh}
            onChange={(e) => setForceRefresh(e.target.checked)}
          />
          <span style={{ color: "var(--studio-ink-secondary)" }}>
            Bypass local cache
          </span>
        </label>
      </div>

      {errorText ? (
        <div
          role="alert"
          data-testid="ai-lesson-error"
          className="rounded-md px-2.5 py-2 text-xs"
          style={{
            backgroundColor: "oklch(0.22 0.06 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-ink)",
          }}
        >
          {errorText}
        </div>
      ) : null}

      {lastResult ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="ai-lesson-result-summary"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md px-3 py-2 font-mono text-[11px] tabular-nums"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink-secondary)",
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            {lastResult.cached ? (
              <Database
                aria-hidden="true"
                className="h-3.5 w-3.5"
                style={{ color: "var(--studio-accent)" }}
              />
            ) : (
              <CheckCircle2
                aria-hidden="true"
                className="h-3.5 w-3.5"
                style={{ color: "var(--studio-success)" }}
              />
            )}
            <strong style={{ color: "var(--studio-ink)" }}>
              {lastResult.cached ? "Cache Hit ($0.00 rebilled)" : "AI Lesson Ready"}
            </strong>{" "}
            · {lastResult.validationStats.totalNotes} notes (
            {lastResult.validationStats.matchedOnsetCount} DSP onset-matched ·{" "}
            {lastResult.validationStats.articulationCount} articulations · avg{" "}
            {Math.round(lastResult.validationStats.averageConfidence * 100)}%)
          </span>

          <span>
            {lastResult.provider}/{lastResult.model} ·{" "}
            {lastResult.cached
              ? "Cached"
              : `Cost ${formatUsdCost(lastResult.totalCostUsd)} (${lastResult.totalInputTokens}/${lastResult.totalOutputTokens} tok)`}{" "}
            · V:{lastResult.validationStats.visibleCount} I:
            {lastResult.validationStats.inferredCount} ?:
            {lastResult.validationStats.uncertainCount}
          </span>
        </div>
      ) : null}
    </section>
  );
}
