"use client";

import React from "react";
import { CheckCircle2, HelpCircle, Info, XCircle } from "lucide-react";
import type { AttemptScoringSummary, NoteEvaluationStatus } from "@/core";

export interface TakeSummaryCardProps {
  title: string;
  subtitle?: string;
  summary: AttemptScoringSummary;
  persistedAttemptId?: string | null;
  saving?: boolean;
  onSelectNote?: (expectedNoteId: string) => void;
  compactTable?: boolean;
}

function statusMeta(status: NoteEvaluationStatus): {
  label: string;
  color: string;
  bg: string;
  symbol: string;
} {
  switch (status) {
    case "hit":
      return {
        label: "Hit",
        color: "var(--studio-success)",
        bg: "oklch(0.20 0.05 150)",
        symbol: "✓",
      };
    case "sharp":
      return {
        label: "Sharp",
        color: "var(--studio-warning)",
        bg: "oklch(0.22 0.05 78)",
        symbol: "♯",
      };
    case "flat":
      return {
        label: "Flat",
        color: "var(--studio-warning)",
        bg: "oklch(0.22 0.05 78)",
        symbol: "♭",
      };
    case "early":
      return {
        label: "Early",
        color: "var(--studio-accent)",
        bg: "var(--studio-accent-soft)",
        symbol: "←",
      };
    case "late":
      return {
        label: "Late",
        color: "var(--studio-warning)",
        bg: "oklch(0.22 0.05 78)",
        symbol: "→",
      };
    case "low_confidence":
      return {
        label: "Low Conf (Neutral)",
        color: "var(--studio-ink-secondary)",
        bg: "var(--studio-rail)",
        symbol: "~?",
      };
    case "missed":
      return {
        label: "Missed",
        color: "var(--studio-danger)",
        bg: "oklch(0.22 0.06 25)",
        symbol: "×",
      };
  }
}

function formatBiasBadge(bias: AttemptScoringSummary["stats"]["timingBiasLabel"]): {
  label: string;
  color: string;
} {
  if (bias === "rushing") {
    return { label: "Rushing", color: "var(--studio-accent)" };
  }
  if (bias === "dragging") {
    return { label: "Dragging", color: "var(--studio-warning)" };
  }
  return { label: "In Pocket", color: "var(--studio-success)" };
}

/**
 * Clean post-take summary card separating accuracy from feel (bias vs SD)
 * and marking low-confidence detections neutrally without penalizing the player.
 */
export function TakeSummaryCard({
  title,
  subtitle,
  summary,
  persistedAttemptId = null,
  saving = false,
  onSelectNote,
  compactTable = false,
}: TakeSummaryCardProps) {
  const { score, evaluatedNotes, stats } = summary;
  const biasBadge = formatBiasBadge(stats.timingBiasLabel);

  return (
    <section
      data-testid="take-summary-card"
      className="flex flex-col gap-4 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-well)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Header + Overall Score */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m-0 text-sm font-semibold">{title}</h3>
            {persistedAttemptId ? (
              <span
                data-testid="attempt-persisted-badge"
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px]"
                style={{
                  backgroundColor: "oklch(0.20 0.05 150)",
                  border: "1px solid var(--studio-success)",
                  color: "var(--studio-success)",
                }}
              >
                <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                <span>Saved to SQLite</span>
              </span>
            ) : saving ? (
              <span
                role="status"
                aria-live="polite"
                className="font-mono text-[10px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Saving take...
              </span>
            ) : null}
          </div>
          {subtitle ? (
            <p
              className="m-0 mt-0.5 text-xs"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {subtitle}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col items-end gap-1">
          <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
            <span
              data-testid="take-overall-score"
              className="text-2xl font-bold"
              style={{
                color:
                  score.overall >= 85
                    ? "var(--studio-success)"
                    : score.overall >= 65
                      ? "var(--studio-primary-text)"
                      : "var(--studio-warning)",
              }}
            >
              {Math.round(score.overall)}
            </span>
            <span
              className="text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              / 100
            </span>
          </div>
          <progress
            aria-label={`Overall take score ${Math.round(score.overall)} out of 100`}
            value={score.overall}
            max={100}
            className="studio-progress w-28"
          />
        </div>
      </div>

      {/* Separated Accuracy vs Feel Metric Tiles */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {score.pitch_accuracy !== null ? (
          <div
            data-testid="score-metric-pitch"
            className="rounded-lg p-2.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Pitch Accuracy (±{summary.configUsed.pitchToleranceCents}¢)
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              {score.pitch_accuracy.toFixed(1)}%
            </div>
          </div>
        ) : null}

        {score.bend_accuracy !== null ? (
          <div
            data-testid="score-metric-bend"
            className="rounded-lg p-2.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Bend Accuracy (≤{summary.configUsed.bendPeakToleranceCents}¢)
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              {score.bend_accuracy.toFixed(1)}/100
            </div>
          </div>
        ) : null}

        {score.vibrato_score !== null ? (
          <div
            data-testid="score-metric-vibrato"
            className="rounded-lg p-2.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Vibrato Quality
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              {score.vibrato_score.toFixed(1)}/100
            </div>
          </div>
        ) : null}

        {score.legato_evenness !== null ? (
          <div
            data-testid="score-metric-legato"
            className="rounded-lg p-2.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Legato Evenness
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              {score.legato_evenness.toFixed(1)}/100
            </div>
          </div>
        ) : null}

        {score.timing_offset_ms !== null ? (
          <div
            data-testid="score-metric-timing-bias"
            className="rounded-lg p-2.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex items-center justify-between gap-1 text-[11px]">
              <span style={{ color: "var(--studio-ink-muted)" }}>
                Timing Bias (Feel)
              </span>
              <span
                className="font-mono text-[10px] font-semibold"
                style={{ color: biasBadge.color }}
              >
                {biasBadge.label}
              </span>
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              {score.timing_offset_ms >= 0 ? "+" : ""}
              {score.timing_offset_ms.toFixed(1)} ms
            </div>
          </div>
        ) : null}

        {score.timing_sd_ms !== null ? (
          <div
            data-testid="score-metric-timing-sd"
            className="rounded-lg p-2.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Timing Consistency (SD)
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              ±{score.timing_sd_ms.toFixed(1)} ms
            </div>
          </div>
        ) : null}
      </div>

      {/* Low-confidence neutrality + latency transparency strip */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 font-mono text-[11px] tabular-nums"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
          color: "var(--studio-ink-secondary)",
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Detected: {stats.detectedCount}/{stats.totalExpected}
          </span>
          <span style={{ color: "var(--studio-success)" }}>
            ✓ Hit: {stats.hitCount}
          </span>
          {stats.missedCount > 0 ? (
            <span
              className="inline-flex items-center gap-1"
              style={{ color: "var(--studio-danger)" }}
            >
              <XCircle aria-hidden="true" className="h-3 w-3" />
              Missed: {stats.missedCount}
            </span>
          ) : null}
          {stats.lowConfidenceCount > 0 ? (
            <span
              data-testid="low-confidence-neutral-badge"
              className="inline-flex items-center gap-1"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              <HelpCircle aria-hidden="true" className="h-3 w-3" />
              Low-Conf Neutral (unpenalized): {stats.lowConfidenceCount}
            </span>
          ) : null}
        </div>
        <span className="inline-flex items-center gap-1">
          <Info aria-hidden="true" className="h-3 w-3" />
          Latency compensated: {stats.appliedLatencyMs.toFixed(1)} ms
        </span>
      </div>

      {/* Per-Note Feedback Table */}
      {evaluatedNotes.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
            <caption className="sr-only">
              Per-note objective scoring diagnostics for {title}
            </caption>
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-muted)",
                }}
              >
                <th scope="col" className="py-1.5 pr-3">
                  #
                </th>
                <th scope="col" className="py-1.5 pr-3">
                  Expected
                </th>
                <th scope="col" className="py-1.5 pr-3">
                  Pos
                </th>
                <th scope="col" className="py-1.5 pr-3">
                  Status
                </th>
                <th scope="col" className="py-1.5 pr-3">
                  Cents Err
                </th>
                <th scope="col" className="py-1.5 pr-3">
                  Timing
                </th>
                <th scope="col" className="py-1.5">
                  Conf
                </th>
              </tr>
            </thead>
            <tbody>
              {(compactTable ? evaluatedNotes.slice(0, 12) : evaluatedNotes).map(
                (item, idx) => {
                  const meta = statusMeta(item.status);
                  const expectedId = item.noteResult.expected_note_id;
                  return (
                    <tr
                      key={item.noteResult.id}
                      data-testid={`note-result-row-${idx + 1}`}
                      onClick={() => {
                        if (expectedId && onSelectNote) {
                          onSelectNote(expectedId);
                        }
                      }}
                      style={{
                        borderBottom: "1px solid var(--studio-border)",
                        cursor: onSelectNote ? "pointer" : "default",
                      }}
                    >
                      <td className="py-1.5 pr-3">{idx + 1}</td>
                      <td className="py-1.5 pr-3 font-semibold">
                        {item.expectedNoteName}
                        {item.isBendNote ? " ↑" : ""}
                      </td>
                      <td
                        className="py-1.5 pr-3"
                        style={{ color: "var(--studio-ink-secondary)" }}
                      >
                        S{item.string}/F{item.fret}
                      </td>
                      <td className="py-1.5 pr-3">
                        <span
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: meta.bg,
                            color: meta.color,
                          }}
                        >
                          <span aria-hidden="true">{meta.symbol}</span>
                          <span>{meta.label}</span>
                        </span>
                      </td>
                      <td className="py-1.5 pr-3">
                        {item.noteResult.cents_error !== null
                          ? `${item.noteResult.cents_error >= 0 ? "+" : ""}${item.noteResult.cents_error.toFixed(1)}¢`
                          : "—"}
                      </td>
                      <td className="py-1.5 pr-3">
                        {item.noteResult.onset_offset_ms !== null
                          ? `${item.noteResult.onset_offset_ms >= 0 ? "+" : ""}${item.noteResult.onset_offset_ms.toFixed(1)} ms`
                          : "—"}
                      </td>
                      <td className="py-1.5">
                        {item.noteResult.detected
                          ? `${Math.round(item.noteResult.confidence * 100)}%`
                          : "0%"}
                      </td>
                    </tr>
                  );
                },
              )}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
