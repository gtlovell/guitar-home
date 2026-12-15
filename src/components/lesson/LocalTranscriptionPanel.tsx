"use client";

import React, { useEffect, useId, useMemo, useState } from "react";
import { Cpu, SlidersHorizontal, Sparkles, Wand2 } from "lucide-react";
import {
  DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS,
  GUITAR_TUNING_PRESETS,
  createEditHistory,
  generateLocalLesson,
  type Attempt,
  type LessonDocument,
  type LessonEditHistory,
  type LocalLessonSummary,
  type QuantizeSubdivision,
  type Song,
  type Stem,
  type TempoMap,
  type TranscriptionAudioSource,
  type TranscriptionSettings,
} from "@/core";
import { decodeAudioArrayBuffer } from "@/lib/audio/audio-context";
import {
  audioBufferToMonoFloat32,
  transcribeGuitarInBrowserWorker,
} from "@/lib/audio/basic-pitch-client";
import { getProcessingService } from "@/lib/processing/processing-service";
import { useTransportStore } from "@/lib/transport/transport-store";

export interface GeneratedLessonPayload {
  lesson: LessonDocument;
  history: LessonEditHistory;
  isDemo: boolean;
}

export interface LocalTranscriptionPanelProps {
  activeSong: Song | null;
  stems?: readonly Stem[];
  takes?: readonly Attempt[];
  activeSongTempoMap?: TempoMap | null;
  onLessonGenerated: (record: GeneratedLessonPayload) => void;
}

interface LastRunTelemetry {
  engineLabel: string;
  executedOffMainThread: boolean;
  sourceLabel: string;
  summary: LocalLessonSummary;
  elapsedMs?: number;
}

export function LocalTranscriptionPanel({
  activeSong,
  stems = [],
  takes = [],
  activeSongTempoMap = null,
  onLessonGenerated,
}: LocalTranscriptionPanelProps) {
  const progressId = useId();
  const mlWorkerStatus = useTransportStore((s) => s.mlWorkerStatus);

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

  // Configurable electric-guitar sensitivity thresholds
  const [onsetThreshold, setOnsetThreshold] = useState<number>(
    DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.onsetThreshold,
  );
  const [frameThreshold, setFrameThreshold] = useState<number>(
    DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.frameThreshold,
  );
  const [minNoteDurationMs, setMinNoteDurationMs] = useState<number>(
    DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.minNoteDurationMs,
  );
  const [quantizeSubdivision, setQuantizeSubdivision] =
    useState<QuantizeSubdivision>(
      DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.quantizeSubdivision,
    );

  const [isTranscribing, setIsTranscribing] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);
  const [stageText, setStageText] = useState<string>("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<LastRunTelemetry | null>(null);

  // Auto-prefer isolated guitar stem whenever one becomes available for the active song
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

  // Clear telemetry when switching songs
  useEffect(() => {
    setLastRun(null);
    setErrorText(null);
    setStageText("");
    setProgress(0);
  }, [activeSong?.id]);

  const handleResetDefaults = () => {
    setOnsetThreshold(DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.onsetThreshold);
    setFrameThreshold(DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.frameThreshold);
    setMinNoteDurationMs(DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.minNoteDurationMs);
    setQuantizeSubdivision(
      DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.quantizeSubdivision,
    );
  };

  const handleGenerateLocalLesson = async () => {
    if (!activeSong || isTranscribing) return;
    setIsTranscribing(true);
    setErrorText(null);
    setProgress(4);
    setStageText("Initializing local Spotify Basic Pitch transcription...");

    const tStart = performance.now();
    const selectedTuning =
      GUITAR_TUNING_PRESETS.find((p) => p.id === tuningPresetId)?.tuning ??
      GUITAR_TUNING_PRESETS[0]!.tuning;

    const settings: Partial<TranscriptionSettings> = {
      onsetThreshold,
      frameThreshold,
      minNoteDurationMs,
      minFrequencyHz: DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.minFrequencyHz,
      maxFrequencyHz: DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.maxFrequencyHz,
      melodiaTrick: true,
      quantizeSubdivision,
      quantizeStrength: 1,
    };

    try {
      const service = getProcessingService();
      const submission = await service.submitLocalTranscription(activeSong.id, {
        source: audioSource,
        attemptId: audioSource === "attempt" ? selectedAttemptId : null,
        tuning: [...selectedTuning],
        capo,
        settings,
        preferBrowserWorker: true,
      });

      const sourceLabel =
        submission.audioSourceUsed === "guitar_stem"
          ? "Isolated Guitar Stem"
          : submission.audioSourceUsed === "attempt"
            ? "Recorded Dry-DI Take"
            : "Song Audio";

      if (submission.mode !== "browser-fallback") {
        const finalJob = await service.waitForJob(
          submission.job.jobId,
          (snapshot) => {
            setProgress(snapshot.progress);
            setStageText(snapshot.stage);
          },
        );

        const createdLesson = finalJob.result?.lesson;
        if (!createdLesson) {
          throw new Error("Transcription finished without a generated LessonDocument");
        }

        const record: GeneratedLessonPayload = {
          lesson: createdLesson,
          history: createEditHistory(),
          isDemo: false,
        };
        onLessonGenerated(record);
        setProgress(100);
        setStageText(finalJob.stage);
        if (finalJob.result?.summary) {
          setLastRun({
            engineLabel:
              finalJob.executionMode === "ml-worker"
                ? `ML Worker (${finalJob.backend ?? "basic_pitch"})`
                : "Local Server DSP Fallback",
            executedOffMainThread: true,
            sourceLabel,
            summary: finalJob.result.summary,
            elapsedMs: Number((performance.now() - tStart).toFixed(0)),
          });
        }
        return;
      }

      // Browser Web Worker fallback (@spotify/basic-pitch off the main UI thread)
      setProgress(8);
      setStageText(`Decoding ${sourceLabel.toLowerCase()} for browser Basic Pitch Web Worker...`);

      const audioRes = await fetch(submission.audioUrl, { cache: "no-store" });
      if (!audioRes.ok) {
        throw new Error(`Could not load ${sourceLabel.toLowerCase()} audio for transcription`);
      }
      const arrayBuf = await audioRes.arrayBuffer();
      const decodedBuffer = await decodeAudioArrayBuffer(arrayBuf);
      const monoSamples = audioBufferToMonoFloat32(decodedBuffer);

      const workerOutput = await transcribeGuitarInBrowserWorker(
        monoSamples,
        decodedBuffer.sampleRate,
        {
          settings: submission.settings,
          onProgress: (pct, stage) => {
            setProgress(Math.min(86, Math.max(12, Math.round(12 + pct * 0.74))));
            setStageText(stage);
          },
        },
      );

      setProgress(90);
      setStageText(
        "Solving playability string/fret boxes, auto-segmenting sections & generating practice cues...",
      );

      const generated = generateLocalLesson({
        songId: activeSong.id,
        title: `${activeSong.title} — ${sourceLabel} Tab`,
        rawNotes: workerOutput.notes,
        songTempoMap: submission.tempoMap ?? activeSongTempoMap,
        durationSeconds: decodedBuffer.duration || submission.songDuration,
        tuning: selectedTuning,
        capo,
        modelUsed: workerOutput.model,
        quantizeSubdivision: submission.settings.quantizeSubdivision,
        quantizeStrength: submission.settings.quantizeStrength,
      });

      setProgress(96);
      setStageText("Saving generated Lesson & Tab to SQLite...");

      const saveRes = await fetch("/api/lessons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lesson: generated.lesson }),
      });
      if (!saveRes.ok) {
        const errBody = (await saveRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || "Failed to save transcribed lesson to SQLite");
      }

      const savedRecord = (await saveRes.json()) as GeneratedLessonPayload;
      onLessonGenerated(savedRecord);

      setProgress(100);
      setStageText(
        `Local lesson ready (${generated.summary.noteCount} notes · ${generated.summary.sectionCount} sections)`,
      );
      setLastRun({
        engineLabel:
          workerOutput.backend === "browser-basic-pitch-worker"
            ? "Browser Web Worker (@spotify/basic-pitch)"
            : "Browser Web Worker (Basic Pitch + DSP)",
        executedOffMainThread: workerOutput.executedIn === "web-worker",
        sourceLabel,
        summary: generated.summary,
        elapsedMs: Number((performance.now() - tStart).toFixed(0)),
      });
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "Local transcription failed",
      );
      setStageText("");
    } finally {
      setIsTranscribing(false);
    }
  };

  if (!activeSong) {
    return (
      <div
        data-testid="local-transcription-panel"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-xs"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
          color: "var(--studio-ink-muted)",
        }}
      >
        <div className="flex items-center gap-2">
          <Wand2
            aria-hidden="true"
            className="h-3.5 w-3.5"
            style={{ color: "var(--studio-accent)" }}
          />
          <span>
            Import or select a song above to transcribe an isolated guitar stem or
            dry-DI clip into a playable local lesson.
          </span>
        </div>
        <span className="font-mono text-[10px]">
          Engine: {mlWorkerStatus === "connected" ? "ML Worker (Basic Pitch)" : "Browser Web Worker Fallback"}
        </span>
      </div>
    );
  }

  return (
    <section
      aria-label="Local Song-to-Lesson Transcription"
      data-testid="local-transcription-panel"
      className="flex flex-col gap-3 rounded-lg p-3"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Wand2
            aria-hidden="true"
            className="h-4 w-4"
            style={{ color: "var(--studio-accent)" }}
          />
          <h3 className="m-0 text-xs font-semibold">
            Local Song-to-Lesson Transcription
          </h3>
          <span
            data-testid="transcription-engine-mode"
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px]"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color:
                mlWorkerStatus === "connected"
                  ? "var(--studio-success)"
                  : "var(--studio-accent)",
            }}
          >
            <Cpu aria-hidden="true" className="h-3 w-3" />
            {mlWorkerStatus === "connected"
              ? "ML Worker · Basic Pitch"
              : "Browser Web Worker · @spotify/basic-pitch"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="transcription-source-select" className="sr-only">
            Transcription audio source
          </label>
          <select
            id="transcription-source-select"
            data-testid="transcription-source-select"
            value={audioSource}
            disabled={isTranscribing}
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
                ? "Isolated Guitar Stem (Recommended)"
                : "Isolated Guitar Stem (Separate stems first)"}
            </option>
            <option value="song_mix">Full Song / Solo Guitar Clip</option>
            <option value="attempt" disabled={audioTakes.length === 0}>
              {audioTakes.length > 0
                ? `Recorded Dry-DI Take (${audioTakes.length})`
                : "Recorded Dry-DI Take (None yet)"}
            </option>
          </select>

          {audioSource === "attempt" && audioTakes.length > 0 ? (
            <>
              <label htmlFor="transcription-attempt-select" className="sr-only">
                Select recorded DI take
              </label>
              <select
                id="transcription-attempt-select"
                data-testid="transcription-attempt-select"
                value={selectedAttemptId}
                disabled={isTranscribing}
                onChange={(e) => setSelectedAttemptId(e.target.value)}
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                {audioTakes.map((take, idx) => (
                  <option key={take.id} value={take.id}>
                    Take #{audioTakes.length - idx} ({Math.round(take.speed * 100)}%)
                  </option>
                ))}
              </select>
            </>
          ) : null}

          <button
            type="button"
            data-testid="generate-local-lesson-btn"
            disabled={isTranscribing}
            onClick={() => void handleGenerateLocalLesson()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              {isTranscribing ? "Transcribing..." : "Generate Local Lesson"}
            </span>
          </button>
        </div>
      </div>

      {/* Collapsible sensitivity & playability options (Modern Web Guidance: native <details>) */}
      <details
        data-testid="transcription-settings-disclosure"
        className="rounded-md px-2.5 py-1.5 text-xs"
        style={{
          backgroundColor: "var(--studio-rail)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <summary
          className="flex cursor-pointer select-none items-center justify-between gap-2 text-[11px] font-medium"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          <span className="inline-flex items-center gap-1.5">
            <SlidersHorizontal aria-hidden="true" className="h-3 w-3" />
            <span>
              Guitar Sensitivity Thresholds & Solver Options (Onset{" "}
              {onsetThreshold.toFixed(2)} · Frame {frameThreshold.toFixed(2)} · Min{" "}
              {minNoteDurationMs} ms)
            </span>
          </span>
        </summary>

        <div className="mt-2.5 grid grid-cols-1 gap-3 border-t pt-2.5 sm:grid-cols-2 lg:grid-cols-3" style={{ borderColor: "var(--studio-border)" }}>
          <label className="flex flex-col gap-1 text-[11px]">
            <span className="flex justify-between">
              <span style={{ color: "var(--studio-ink-secondary)" }}>
                Onset Threshold (Fret Noise Gate)
              </span>
              <span className="font-mono tabular-nums">{onsetThreshold.toFixed(2)}</span>
            </span>
            <input
              type="range"
              data-testid="transcription-onset-threshold"
              min={0.15}
              max={0.9}
              step={0.05}
              value={onsetThreshold}
              onChange={(e) => setOnsetThreshold(Number(e.target.value))}
              className="studio-range"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <span className="flex justify-between">
              <span style={{ color: "var(--studio-ink-secondary)" }}>
                Frame Threshold (Harmonic Bleed)
              </span>
              <span className="font-mono tabular-nums">{frameThreshold.toFixed(2)}</span>
            </span>
            <input
              type="range"
              data-testid="transcription-frame-threshold"
              min={0.1}
              max={0.85}
              step={0.05}
              value={frameThreshold}
              onChange={(e) => setFrameThreshold(Number(e.target.value))}
              className="studio-range"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <span className="flex justify-between">
              <span style={{ color: "var(--studio-ink-secondary)" }}>
                Min Note Duration
              </span>
              <span className="font-mono tabular-nums">{minNoteDurationMs} ms</span>
            </span>
            <input
              type="range"
              data-testid="transcription-min-duration"
              min={25}
              max={200}
              step={5}
              value={minNoteDurationMs}
              onChange={(e) => setMinNoteDurationMs(Number(e.target.value))}
              className="studio-range"
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: "var(--studio-ink-secondary)" }}>
              Target Tuning
            </span>
            <select
              data-testid="transcription-tuning-select"
              value={tuningPresetId}
              onChange={(e) => setTuningPresetId(e.target.value)}
              className="h-7 rounded px-2 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              {GUITAR_TUNING_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: "var(--studio-ink-secondary)" }}>
              Capo Fret
            </span>
            <select
              data-testid="transcription-capo-select"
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

          <div className="flex items-end justify-between gap-2">
            <label className="flex flex-1 flex-col gap-1 text-[11px]">
              <span style={{ color: "var(--studio-ink-secondary)" }}>
                Beat Grid Snap
              </span>
              <select
                data-testid="transcription-quantize-select"
                value={String(quantizeSubdivision)}
                onChange={(e) =>
                  setQuantizeSubdivision(
                    Number(e.target.value) as QuantizeSubdivision,
                  )
                }
                className="h-7 rounded px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="0.25">16th Notes (0.25 beat)</option>
                <option value="0.5">8th Notes (0.5 beat)</option>
                <option value="0.3333">Triplets (1/3 beat)</option>
                <option value="0.125">32nd Notes (0.125 beat)</option>
              </select>
            </label>
            <button
              type="button"
              onClick={handleResetDefaults}
              className="h-7 rounded px-2 text-[11px]"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              Defaults
            </button>
          </div>
        </div>
      </details>

      {/* Live progress & status announcement */}
      {isTranscribing ? (
        <div
          data-testid="transcription-progress-bar"
          className="flex flex-col gap-1.5"
        >
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={progressId} role="status" aria-live="polite">
              {stageText || "Transcribing guitar audio..."}
            </label>
            <span className="font-mono tabular-nums" style={{ color: "var(--studio-accent)" }}>
              {progress}%
            </span>
          </div>
          <progress
            id={progressId}
            className="studio-progress"
            max={100}
            value={progress}
          />
        </div>
      ) : null}

      {errorText ? (
        <div
          role="alert"
          data-testid="transcription-error"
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

      {lastRun && !isTranscribing ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="transcription-result-summary"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2.5 py-1.5 font-mono text-[11px] tabular-nums"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink-secondary)",
          }}
        >
          <span>
            <strong style={{ color: "var(--studio-success)" }}>
              Transcribed {lastRun.summary.noteCount} notes
            </strong>{" "}
            from {lastRun.sourceLabel} · {lastRun.summary.sectionCount} section
            {lastRun.summary.sectionCount === 1 ? "" : "s"} ·{" "}
            {lastRun.summary.cueCount} practice cues
          </span>
          <span>
            Avg conf {Math.round(lastRun.summary.averageConfidence * 100)}% ·{" "}
            {lastRun.summary.uncertainNoteCount} uncertain · ±
            {lastRun.summary.averageTimingOffsetMs} ms offset preserved ·{" "}
            {lastRun.engineLabel}
          </span>
        </div>
      ) : null}
    </section>
  );
}
