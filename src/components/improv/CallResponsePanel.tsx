"use client";

import React, { type ChangeEvent } from "react";
import {
  AudioWaveform,
  CheckCircle2,
  Mic,
  Pause,
  Play,
  Sparkles,
  Square,
  Target,
  Upload,
} from "lucide-react";
import type {
  CallResponseEvaluation,
  CallResponsePhaseSnapshot,
  CallResponsePlan,
} from "@/core";

export interface CallResponsePanelProps {
  plan: CallResponsePlan;
  phaseSnapshot: CallResponsePhaseSnapshot;
  isLoopPlaying: boolean;
  isRecordingResponse: boolean;
  autoCaptureDi: boolean;
  isBusy: boolean;
  latestEvaluation: CallResponseEvaluation | null;
  cycleCount: number;
  lastSavedAttemptId: string | null;
  errorMessage: string | null;
  onToggleLoopPlay: () => void;
  onToggleAutoCapture: () => void;
  onToggleLiveRecordResponse: () => void;
  onUploadResponseWav: (e: ChangeEvent<HTMLInputElement>) => void;
  onSimulateResponse: (
    profile: "guide_tones" | "roots_only" | "off_grid_outside",
  ) => void;
}

const CATEGORY_COLORS: Record<string, string> = {
  guide_tone: "var(--studio-success)",
  prepared_tension: "var(--studio-accent)",
  root_or_fifth: "var(--studio-primary-text)",
  scale_tone: "var(--studio-ink-secondary)",
  resolved_chromatic: "var(--studio-accent)",
  outside: "var(--studio-danger)",
};

export function CallResponsePanel({
  plan,
  phaseSnapshot,
  isLoopPlaying,
  isRecordingResponse,
  autoCaptureDi,
  isBusy,
  latestEvaluation,
  cycleCount,
  lastSavedAttemptId,
  errorMessage,
  onToggleLoopPlay,
  onToggleAutoCapture,
  onToggleLiveRecordResponse,
  onUploadResponseWav,
  onSimulateResponse,
}: CallResponsePanelProps) {
  const isResponsePhase = phaseSnapshot.phase === "response";

  return (
    <section
      data-testid="call-response-panel"
      className="flex flex-col gap-4 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: `1px solid ${
          isResponsePhase ? "var(--studio-success)" : "var(--studio-accent)"
        }`,
      }}
    >
      {/* Header & Live Call/Response Phase Status */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider"
              style={{
                backgroundColor: "var(--studio-accent)",
                color: "oklch(0.10 0 0)",
              }}
            >
              <AudioWaveform aria-hidden="true" className="h-3.5 w-3.5" />
              Call &amp; Response
            </span>

            <span
              data-testid="call-response-phase-badge"
              className="rounded-md px-2.5 py-0.5 font-mono text-xs font-bold uppercase tracking-wider"
              style={{
                backgroundColor: isResponsePhase
                  ? "oklch(0.24 0.08 150)"
                  : "oklch(0.24 0.08 250)",
                border: `1px solid ${
                  isResponsePhase
                    ? "var(--studio-success)"
                    : "oklch(0.60 0.21 252)"
                }`,
                color: isResponsePhase
                  ? "var(--studio-success)"
                  : "oklch(0.84 0.14 250)",
              }}
            >
              {isResponsePhase
                ? `YOUR TURN · RESPONSE (Bars ${plan.callBars + 1}–${plan.totalBars})`
                : `LISTEN · CALL PHRASE (Bars 1–${plan.callBars})`}
            </span>

            <span
              className="font-mono text-xs tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Bar {phaseSnapshot.barInLoop}/{plan.totalBars} ·{" "}
              {phaseSnapshot.activeChordSpan.symbol} · Cycles: {cycleCount}
            </span>
          </div>

          <p
            className="m-0 text-xs"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Bars 1–{plan.callBars} play the musical call over backing; bars{" "}
            {plan.callBars + 1}–{plan.totalBars} mute the lead guitar so you
            improvise over dry DI using the blue{" "}
            <strong style={{ color: "oklch(0.75 0.16 250)" }}>IN</strong> entry
            note and green target landing tones.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="cr-play-loop-btn"
            aria-pressed={isLoopPlaying}
            onClick={onToggleLoopPlay}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold"
            style={{
              backgroundColor: isLoopPlaying
                ? "var(--studio-accent)"
                : "var(--studio-primary)",
              color: isLoopPlaying ? "oklch(0.10 0 0)" : "var(--studio-primary-fg)",
            }}
          >
            {isLoopPlaying ? (
              <>
                <Pause aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Pause Loop</span>
              </>
            ) : (
              <>
                <Play aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Start Call &amp; Response Loop</span>
              </>
            )}
          </button>

          <button
            type="button"
            data-testid="cr-auto-capture-toggle"
            aria-pressed={autoCaptureDi}
            onClick={onToggleAutoCapture}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            style={{
              backgroundColor: autoCaptureDi
                ? "oklch(0.22 0.06 150)"
                : "var(--studio-well)",
              border: `1px solid ${
                autoCaptureDi ? "var(--studio-success)" : "var(--studio-border)"
              }`,
              color: autoCaptureDi
                ? "var(--studio-success)"
                : "var(--studio-ink-secondary)",
            }}
          >
            <Mic aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Auto-Arm DI on Response: {autoCaptureDi ? "On" : "Off"}</span>
          </button>
        </div>
      </div>

      {/* Split Call vs Response Visual Bar + Entry/Landing Note Targets */}
      <div className="grid gap-3 md:grid-cols-2">
        <div
          className="flex flex-col gap-1.5 rounded-lg p-3"
          style={{
            backgroundColor: !isResponsePhase
              ? "oklch(0.20 0.045 250)"
              : "var(--studio-well)",
            border: `1px solid ${
              !isResponsePhase ? "oklch(0.60 0.21 252)" : "var(--studio-border)"
            }`,
          }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold">
              Half 1 · Call Audition (Bars 1–{plan.callBars})
            </span>
            <span
              className="font-mono text-[11px]"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Lead Active · {plan.callNotes.length} notes
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/30">
            <div
              className="h-full transition-all duration-100"
              style={{
                width: `${!isResponsePhase ? Math.round(phaseSnapshot.phaseProgress * 100) : 100}%`,
                backgroundColor: "oklch(0.60 0.21 252)",
              }}
            />
          </div>
        </div>

        <div
          className="flex flex-col gap-1.5 rounded-lg p-3"
          style={{
            backgroundColor: isResponsePhase
              ? "oklch(0.21 0.06 150)"
              : "var(--studio-well)",
            border: `1px solid ${
              isResponsePhase ? "var(--studio-success)" : "var(--studio-border)"
            }`,
          }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold">
              Half 2 · Your Response (Bars {plan.callBars + 1}–{plan.totalBars})
            </span>
            <span
              data-testid="cr-lead-muted-badge"
              className="font-mono text-[11px]"
              style={{ color: "var(--studio-success)" }}
            >
              Lead Muted · Dry DI Capture
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/30">
            <div
              className="h-full transition-all duration-100"
              style={{
                width: `${isResponsePhase ? Math.round(phaseSnapshot.phaseProgress * 100) : 0}%`,
                backgroundColor: "var(--studio-success)",
              }}
            />
          </div>
        </div>
      </div>

      {/* Blue IN Entry Note & Green Landing Targets Strip */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <span
            data-testid="cr-entry-note-badge"
            className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[11px] font-semibold"
            style={{
              backgroundColor: "oklch(0.24 0.10 252)",
              border: "1px solid oklch(0.60 0.21 252)",
              color: "oklch(0.90 0.08 250)",
            }}
          >
            <Target aria-hidden="true" className="h-3 w-3" />
            {plan.entryNote
              ? `Blue IN: ${plan.entryNote.noteName} (S${plan.entryNote.string}/F${plan.entryNote.fret})`
              : "Blue IN: Chord Guide Tone"}
          </span>

          <span
            data-testid="cr-landing-targets-badge"
            className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[11px] font-semibold"
            style={{
              backgroundColor: "oklch(0.22 0.065 150)",
              border: "1px solid var(--studio-success)",
              color: "var(--studio-success)",
            }}
          >
            Green Targets ({plan.firstResponseChord.symbol}):{" "}
            {plan.firstResponseChord.parsed.degrees
              .slice(0, 5)
              .map((d) => `${d.degreeLabel}`)
              .join(" · ")}
          </span>
        </div>

        <span
          className="font-mono text-[11px]"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          Final resolution chord: {plan.finalResponseChord.symbol}
        </span>
      </div>

      {/* Live Response Recording & Deterministic Verification Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="cr-record-response-btn"
            disabled={isBusy}
            onClick={onToggleLiveRecordResponse}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-50"
            style={{
              backgroundColor: isRecordingResponse
                ? "var(--studio-danger)"
                : "var(--studio-success)",
              color: isRecordingResponse ? "oklch(0.99 0 0)" : "oklch(0.10 0 0)",
            }}
          >
            {isRecordingResponse ? (
              <>
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Stop &amp; Score Response</span>
              </>
            ) : (
              <>
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Record Live DI Response</span>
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
            <span>Upload Response WAV</span>
            <input
              type="file"
              accept=".wav,audio/wav"
              onChange={onUploadResponseWav}
              disabled={isBusy}
              className="sr-only"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="cr-simulate-guide-tones-btn"
            disabled={isBusy || isRecordingResponse}
            onClick={() => onSimulateResponse("guide_tones")}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "oklch(0.22 0.055 150)",
              border: "1px solid var(--studio-success)",
              color: "var(--studio-success)",
            }}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              {isBusy ? "Scoring…" : "Verify Guide-Tone Response (DI Synth)"}
            </span>
          </button>

          <button
            type="button"
            data-testid="cr-simulate-roots-btn"
            disabled={isBusy || isRecordingResponse}
            onClick={() => onSimulateResponse("roots_only")}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <span>Verify Roots-Only</span>
          </button>
        </div>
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

      {/* Immediate Post-Cycle Landing-Note & Pocket Feedback */}
      {latestEvaluation ? (
        <div
          data-testid="cr-evaluation-card"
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
              <span>Response Feedback</span>
              {lastSavedAttemptId ? (
                <span
                  data-testid="cr-persisted-badge"
                  className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                  style={{
                    backgroundColor: "oklch(0.22 0.06 150)",
                    color: "var(--studio-success)",
                  }}
                >
                  Saved to SQLite
                </span>
              ) : null}
            </div>
            <span
              data-testid="cr-overall-score"
              className="font-mono text-sm font-bold tabular-nums"
              style={{ color: "var(--studio-primary-text)" }}
            >
              Overall {latestEvaluation.score.overall}%
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <div
              className="rounded-md p-2.5"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[10px] uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Chord-Tone Targeting
              </div>
              <div
                data-testid="cr-chord-tone-score"
                className="mt-0.5 font-mono text-lg font-bold tabular-nums"
                style={{ color: "var(--studio-success)" }}
              >
                {latestEvaluation.chordToneTargeting}%
              </div>
              <div
                className="font-mono text-[10px]"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                {latestEvaluation.breakdown.guideToneHits} guide ·{" "}
                {latestEvaluation.breakdown.tensionHits} tensions ·{" "}
                {latestEvaluation.breakdown.rootFifthHits} root/5th
              </div>
            </div>

            <div
              className="rounded-md p-2.5"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[10px] uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Groove Pocket (Offset / SD)
              </div>
              <div
                data-testid="cr-groove-pocket"
                className="mt-0.5 font-mono text-lg font-bold tabular-nums"
                style={{ color: "var(--studio-accent)" }}
              >
                {latestEvaluation.timingOffsetMs !== null
                  ? `${latestEvaluation.timingOffsetMs >= 0 ? "+" : ""}${latestEvaluation.timingOffsetMs}ms`
                  : "—"}
              </div>
              <div
                className="font-mono text-[10px]"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                SD {latestEvaluation.timingSdMs ?? "—"}ms ·{" "}
                {latestEvaluation.timingBiasLabel.replace("_", " ")}
              </div>
            </div>

            <div
              className="rounded-md p-2.5"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[10px] uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Phrase Resolution
              </div>
              <div
                data-testid="cr-resolution-score"
                className="mt-0.5 font-mono text-lg font-bold tabular-nums"
                style={{
                  color: latestEvaluation.breakdown.resolvedOnTarget
                    ? "var(--studio-success)"
                    : "var(--studio-warning)",
                }}
              >
                {latestEvaluation.phraseResolutionScore}%
              </div>
              <div
                className="font-mono text-[10px]"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                End: {latestEvaluation.breakdown.finalNoteName ?? "—"} (
                {latestEvaluation.breakdown.finalNoteDegree ?? "—"}) on{" "}
                {latestEvaluation.breakdown.finalChordSymbol}
              </div>
            </div>
          </div>

          <p
            className="m-0 text-xs"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            {latestEvaluation.coachingSummary}
          </p>

          {/* Per-note landing pills */}
          {latestEvaluation.noteFeedback.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {latestEvaluation.noteFeedback.map((nf) => (
                <span
                  key={`cr-nf-${nf.noteIndex}`}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px] tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: `1px solid ${
                      CATEGORY_COLORS[nf.category] ?? "var(--studio-border)"
                    }`,
                    color: CATEGORY_COLORS[nf.category] ?? "var(--studio-ink)",
                  }}
                >
                  <span>{nf.noteName}</span>
                  <span>({nf.degreeLabel})</span>
                  {nf.nearEntryNote ? (
                    <span style={{ color: "oklch(0.75 0.16 250)" }}>IN</span>
                  ) : null}
                  {nf.isFinalResolution ? <span>★</span> : null}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
