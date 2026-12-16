"use client";

import React, { type ChangeEvent } from "react";
import {
  CalendarClock,
  CheckCircle2,
  Ear,
  Eye,
  EyeOff,
  Headphones,
  Mic,
  Pause,
  Play,
  Sparkles,
  Square,
  Upload,
} from "lucide-react";
import {
  EAR_SPEED_PRESETS,
  formatReviewInterval,
  midiToNoteName,
  type EarSpeedPreset,
  type EarTrainingEvaluation,
  type EarTrainingVisibility,
  type GeneratedPhrase,
  type ReviewItem,
} from "@/core";

export interface EarTrainingPanelProps {
  phrase: GeneratedPhrase;
  speedPercent: EarSpeedPreset;
  startingNoteOnly: boolean;
  isPeeking: boolean;
  isRevealed: boolean;
  visibility: EarTrainingVisibility;
  isPlayingPhrase: boolean;
  isRecordingAnswer: boolean;
  isBusy: boolean;
  peeksUsed: number;
  sessionStats: {
    attempts: number;
    blindSolves: number;
    averageMatchPercent: number | null;
  };
  latestEvaluation: EarTrainingEvaluation | null;
  savedReviewItem: ReviewItem | null;
  errorMessage: string | null;
  onSelectSpeed: (speed: EarSpeedPreset) => void;
  onToggleStartingNoteOnly: () => void;
  onPeekStart: () => void;
  onPeekEnd: () => void;
  onToggleReveal: () => void;
  onTogglePlayPhrase: () => void;
  onToggleRecordAnswer: () => void;
  onUploadAnswerWav: (e: ChangeEvent<HTMLInputElement>) => void;
  onSimulateAnswer: (quality: "clean" | "partial") => void;
  onNextMysteryPhrase: () => void;
}

export function EarTrainingPanel({
  phrase,
  speedPercent,
  startingNoteOnly,
  isPeeking,
  isRevealed,
  visibility,
  isPlayingPhrase,
  isRecordingAnswer,
  isBusy,
  peeksUsed,
  sessionStats,
  latestEvaluation,
  savedReviewItem,
  errorMessage,
  onSelectSpeed,
  onToggleStartingNoteOnly,
  onPeekStart,
  onPeekEnd,
  onToggleReveal,
  onTogglePlayPhrase,
  onToggleRecordAnswer,
  onUploadAnswerWav,
  onSimulateAnswer,
  onNextMysteryPhrase,
}: EarTrainingPanelProps) {
  const firstNote = phrase.notes[0] ?? null;

  return (
    <section
      data-testid="ear-training-panel"
      className="flex flex-col gap-4 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-warning)",
      }}
    >
      {/* Header & Blind Status */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider"
              style={{
                backgroundColor: "var(--studio-warning)",
                color: "oklch(0.10 0 0)",
              }}
            >
              <Ear aria-hidden="true" className="h-3.5 w-3.5" />
              Ear Training
            </span>

            <span
              data-testid="ear-visibility-status"
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold"
              style={{
                backgroundColor: visibility.isBlind
                  ? "oklch(0.24 0.06 75)"
                  : "oklch(0.22 0.06 150)",
                border: `1px solid ${
                  visibility.isBlind
                    ? "var(--studio-warning)"
                    : "var(--studio-success)"
                }`,
                color: visibility.isBlind
                  ? "var(--studio-warning)"
                  : "var(--studio-success)",
              }}
            >
              {visibility.isBlind ? (
                <EyeOff aria-hidden="true" className="h-3 w-3" />
              ) : (
                <Eye aria-hidden="true" className="h-3 w-3" />
              )}
              {visibility.statusLabel}
            </span>

            <span
              className="font-mono text-xs tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {phrase.notes.length} target notes · Peeks: {peeksUsed}
            </span>
          </div>

          <p
            className="m-0 text-xs"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Staff, tab, and chord heatmap stay hidden while you listen at 50%,
            75%, or 100% speed and play back the phrase on dry DI for instant
            note-match scoring and spaced repetition.
          </p>
        </div>

        <button
          type="button"
          data-testid="ear-next-phrase-btn"
          onClick={onNextMysteryPhrase}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border-strong)",
            color: "var(--studio-ink)",
          }}
        >
          <Headphones aria-hidden="true" className="h-3.5 w-3.5" />
          <span>New Hidden Phrase</span>
        </button>
      </div>

      {/* Speed Presets (50% / 75% / 100%) + Starting Note Hint + Peek / Reveal */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg p-3"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="ear-play-phrase-btn"
            aria-pressed={isPlayingPhrase}
            onClick={onTogglePlayPhrase}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold"
            style={{
              backgroundColor: isPlayingPhrase
                ? "var(--studio-accent)"
                : "var(--studio-primary)",
              color: isPlayingPhrase
                ? "oklch(0.10 0 0)"
                : "var(--studio-primary-fg)",
            }}
          >
            {isPlayingPhrase ? (
              <>
                <Pause aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Stop Audition</span>
              </>
            ) : (
              <>
                <Play aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Play Phrase ({speedPercent}%)</span>
              </>
            )}
          </button>

          <div
            className="flex items-center gap-1 rounded-lg p-1"
            role="group"
            aria-label="Ear training playback speed"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            {EAR_SPEED_PRESETS.map((preset) => {
              const active = speedPercent === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  data-testid={`ear-speed-${preset}`}
                  aria-pressed={active}
                  onClick={() => onSelectSpeed(preset)}
                  className="h-7 rounded-md px-2.5 font-mono text-xs font-semibold tabular-nums"
                  style={{
                    backgroundColor: active
                      ? "var(--studio-warning)"
                      : "transparent",
                    color: active
                      ? "oklch(0.10 0 0)"
                      : "var(--studio-ink-secondary)",
                  }}
                >
                  {preset}%
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Middle difficulty toggle: Show starting note only */}
          <button
            type="button"
            data-testid="ear-starting-note-toggle"
            aria-pressed={startingNoteOnly}
            onClick={onToggleStartingNoteOnly}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            style={{
              backgroundColor: startingNoteOnly
                ? "var(--studio-accent-soft)"
                : "var(--studio-surface)",
              border: `1px solid ${
                startingNoteOnly
                  ? "var(--studio-accent)"
                  : "var(--studio-border-strong)"
              }`,
              color: startingNoteOnly
                ? "var(--studio-accent)"
                : "var(--studio-ink-secondary)",
            }}
          >
            <span>Show starting note only</span>
            {startingNoteOnly && firstNote ? (
              <span
                data-testid="ear-starting-note-hint-pill"
                className="rounded px-1.5 py-0.2 font-mono text-[10px] font-bold"
                style={{
                  backgroundColor: "var(--studio-well)",
                  color: "var(--studio-accent)",
                }}
              >
                {midiToNoteName(firstNote.midiPitch)} · S{firstNote.string}/F
                {firstNote.fret}
              </span>
            ) : null}
          </button>

          {/* Hold-to-Peek */}
          <button
            type="button"
            data-testid="ear-hold-peek-btn"
            aria-pressed={isPeeking}
            onPointerDown={onPeekStart}
            onPointerUp={onPeekEnd}
            onPointerLeave={onPeekEnd}
            onPointerCancel={onPeekEnd}
            onBlur={onPeekEnd}
            onKeyDown={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                onPeekStart();
              }
            }}
            onKeyUp={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                onPeekEnd();
              }
            }}
            className="inline-flex h-8 select-none items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            style={{
              backgroundColor: isPeeking
                ? "oklch(0.24 0.08 75)"
                : "var(--studio-surface)",
              border: `1px solid ${
                isPeeking ? "var(--studio-warning)" : "var(--studio-border-strong)"
              }`,
              color: isPeeking ? "var(--studio-warning)" : "var(--studio-ink)",
            }}
          >
            <Eye aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{isPeeking ? "Peeking…" : "Hold to Peek"}</span>
          </button>

          {/* Reveal / Hide Toggle */}
          <button
            type="button"
            data-testid="ear-reveal-btn"
            aria-pressed={isRevealed}
            onClick={onToggleReveal}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
            style={{
              backgroundColor: isRevealed
                ? "var(--studio-success)"
                : "var(--studio-surface)",
              border: `1px solid ${
                isRevealed
                  ? "var(--studio-success)"
                  : "var(--studio-border-strong)"
              }`,
              color: isRevealed ? "oklch(0.10 0 0)" : "var(--studio-ink)",
            }}
          >
            {isRevealed ? (
              <>
                <EyeOff aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Hide Answer</span>
              </>
            ) : (
              <>
                <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Reveal Answer</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* DI Playback Check & Session Accuracy Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="ear-record-answer-btn"
            disabled={isBusy}
            onClick={onToggleRecordAnswer}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-50"
            style={{
              backgroundColor: isRecordingAnswer
                ? "var(--studio-danger)"
                : "var(--studio-success)",
              color: isRecordingAnswer ? "oklch(0.99 0 0)" : "oklch(0.10 0 0)",
            }}
          >
            {isRecordingAnswer ? (
              <>
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Stop &amp; Check DI Answer</span>
              </>
            ) : (
              <>
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Play Answer via DI</span>
              </>
            )}
          </button>

          <label
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <Upload aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Upload DI WAV</span>
            <input
              type="file"
              accept=".wav,audio/wav"
              onChange={onUploadAnswerWav}
              disabled={isBusy}
              className="sr-only"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="ear-simulate-clean-btn"
            disabled={isBusy || isRecordingAnswer}
            onClick={() => onSimulateAnswer("clean")}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "oklch(0.22 0.055 150)",
              border: "1px solid var(--studio-success)",
              color: "var(--studio-success)",
            }}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              {isBusy ? "Checking…" : "Verify Exact DI Answer (Synth)"}
            </span>
          </button>

          <button
            type="button"
            data-testid="ear-simulate-partial-btn"
            disabled={isBusy || isRecordingAnswer}
            onClick={() => onSimulateAnswer("partial")}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <span>Verify Partial Match</span>
          </button>
        </div>
      </div>

      {/* Session Accuracy Summary Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 font-mono text-[11px] tabular-nums"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
          color: "var(--studio-ink-secondary)",
        }}
      >
        <span>
          Session Attempts: <strong style={{ color: "var(--studio-ink)" }}>{sessionStats.attempts}</strong>
        </span>
        <span>
          Avg Note Match:{" "}
          <strong style={{ color: "var(--studio-accent)" }}>
            {sessionStats.averageMatchPercent !== null
              ? `${sessionStats.averageMatchPercent}%`
              : "—"}
          </strong>
        </span>
        <span>
          Blind Solves:{" "}
          <strong style={{ color: "var(--studio-success)" }}>
            {sessionStats.blindSolves}
          </strong>
        </span>
      </div>

      {errorMessage ? (
        <p
          role="alert"
          className="m-0 rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "oklch(0.22 0.06 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-danger)",
          }}
        >
          {errorMessage}
        </p>
      ) : null}

      {/* Instant Note-Match & Spaced-Repetition (`ReviewItem`) Result Card */}
      {latestEvaluation ? (
        <div
          data-testid="ear-evaluation-card"
          className="flex flex-col gap-3 rounded-lg p-3.5"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border-strong)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <CheckCircle2
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-success)" }}
              />
              <span>DI Ear Check Result ({latestEvaluation.speedPercent}%)</span>
              {latestEvaluation.blindSolve ? (
                <span
                  data-testid="ear-blind-solve-badge"
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold"
                  style={{
                    backgroundColor: "oklch(0.22 0.06 150)",
                    color: "var(--studio-success)",
                  }}
                >
                  BLIND SOLVE
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
              <span
                data-testid="ear-note-match-score"
                className="font-bold"
                style={{ color: "var(--studio-success)" }}
              >
                {latestEvaluation.noteMatchPercent}% Note Match (
                {latestEvaluation.exactMatches}/{latestEvaluation.totalExpectedNotes})
              </span>
              <span style={{ color: "var(--studio-accent)" }}>
                Contour {latestEvaluation.contourAccuracyPercent}%
              </span>
            </div>
          </div>

          {/* Note-by-note match dots (spoilers stay masked while blind!) */}
          <div className="flex flex-wrap gap-1.5">
            {latestEvaluation.noteComparisons.map((nc) => {
              const color =
                nc.status === "exact"
                  ? "var(--studio-success)"
                  : nc.status === "octave_match"
                    ? "var(--studio-accent)"
                    : nc.status === "wrong_pitch"
                      ? "var(--studio-warning)"
                      : "var(--studio-danger)";
              const showPitch =
                !visibility.isBlind ||
                (visibility.showStartingNoteOnly && nc.index === 0);
              return (
                <span
                  key={`ear-nc-${nc.index}`}
                  className="rounded px-2 py-0.5 font-mono text-[10px] tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: `1px solid ${color}`,
                    color,
                  }}
                >
                  #{nc.index + 1}{" "}
                  {showPitch
                    ? `${nc.expectedNoteName} ${nc.status === "exact" ? "✓" : nc.status === "missed" ? "×" : "≠"}`
                    : nc.status === "exact"
                      ? "✓"
                      : nc.status === "missed"
                        ? "×"
                        : "≠"}
                </span>
              );
            })}
          </div>

          {/* Spaced Repetition (`ReviewItem`) Persistence Feedback */}
          <div
            data-testid="ear-review-item-card"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md px-3 py-2 text-xs"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex items-center gap-2">
              <CalendarClock
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-accent)" }}
              />
              <span>
                <strong>Spaced Repetition (ReviewItem)</strong>:{" "}
                {savedReviewItem
                  ? `Next review in ${formatReviewInterval(savedReviewItem.interval)} · Ease ${savedReviewItem.ease.toFixed(2)} · Last ${savedReviewItem.last_score ?? "—"}%`
                  : `Projected next review in ${formatReviewInterval(latestEvaluation.reviewProjection.nextIntervalDays)} · Ease ${latestEvaluation.reviewProjection.item.ease.toFixed(2)}`}
              </span>
            </div>
            {savedReviewItem ? (
              <span
                data-testid="ear-review-persisted-badge"
                className="font-mono text-[10px] font-semibold"
                style={{ color: "var(--studio-success)" }}
              >
                Synced to Review Queue
              </span>
            ) : null}
          </div>

          <p
            className="m-0 text-xs"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            {latestEvaluation.coachingSummary}
          </p>
        </div>
      ) : null}
    </section>
  );
}
