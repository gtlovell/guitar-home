"use client";

import React, { useEffect, useRef } from "react";
import Link from "next/link";
import { Video, Volume2, X } from "lucide-react";
import type {
  Attempt,
  AttemptScore,
  Drill,
  NoteResult,
  TempoProgressionCue,
} from "@/core";

export interface DrilldownAttemptItem extends Attempt {
  score: AttemptScore | null;
  noteResults: NoteResult[];
  noteResultCount: number;
  drill: Drill | null;
  targetLabel: string;
  hasRecording: boolean;
  videoRecordingId?: string | null;
  tempoCue: TempoProgressionCue;
}

interface AttemptDetailDialogProps {
  attempt: DrilldownAttemptItem | null;
  onClose: () => void;
}

/**
 * Native `<dialog>` take-detail drilldown modal following Modern Web Guidance:
 *  - Uses `showModal()`, native `Esc` & light-dismiss (`closedby="any"` + fallback),
 *    no redundant `role="dialog"` / `aria-modal`, and level-1 modal heading.
 */
export function AttemptDetailDialog({
  attempt,
  onClose,
}: AttemptDetailDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (attempt) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [attempt]);

  // Light-dismiss fallback for browsers without native `closedby="any"`
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      onClose();
    };
    dialog.addEventListener("close", handleClose);

    if ("closedBy" in HTMLDialogElement.prototype) {
      return () => {
        dialog.removeEventListener("close", handleClose);
      };
    }

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close();
      }
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);

    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [onClose]);

  const dialogProps = {
    closedby: "any",
  } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="take-detail-dialog-title"
      data-testid="attempt-detail-dialog"
      className="studio-dialog"
      {...dialogProps}
    >
      {attempt ? (
        <div className="flex max-h-[85dvh] flex-col">
          <div
            className="flex items-start justify-between gap-4 px-5 py-4"
            style={{ borderBottom: "1px solid var(--studio-border)" }}
          >
            <div className="min-w-0">
              <h1
                id="take-detail-dialog-title"
                className="m-0 text-base font-semibold tracking-tight"
              >
                {attempt.targetLabel}
              </h1>
              <p
                className="m-0 mt-1 font-mono text-xs tabular-nums"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                {attempt.target_type.toUpperCase()} · {attempt.tempo} BPM ·{" "}
                {Math.round(attempt.speed * 100)}% speed ·{" "}
                {new Date(attempt.created_at).toLocaleString()}
              </p>
            </div>
            <form method="dialog">
              <button
                type="submit"
                autoFocus
                aria-label="Close take details"
                data-testid="close-attempt-detail-btn"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </form>
          </div>

          <div className="flex flex-col gap-5 overflow-y-auto p-5">
            {/* Score KPI breakdown */}
            {attempt.score ? (
              <div className="grid gap-3 sm:grid-cols-4">
                <div
                  className="rounded-lg p-3"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Overall
                  </div>
                  <div
                    className="mt-1 font-mono text-lg font-bold tabular-nums"
                    style={{ color: "var(--studio-primary-text)" }}
                  >
                    {Math.round(attempt.score.overall)}/100
                  </div>
                </div>
                <div
                  className="rounded-lg p-3"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Pitch / Bends
                  </div>
                  <div className="mt-1 font-mono text-xs font-semibold tabular-nums">
                    {attempt.score.pitch_accuracy !== null
                      ? `Pitch ${attempt.score.pitch_accuracy.toFixed(1)}%`
                      : "Pitch —"}
                    {" · "}
                    {attempt.score.bend_accuracy !== null
                      ? `Bend ${attempt.score.bend_accuracy.toFixed(1)}`
                      : "Bend —"}
                  </div>
                </div>
                <div
                  className="rounded-lg p-3"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Timing Bias / SD
                  </div>
                  <div className="mt-1 font-mono text-xs font-semibold tabular-nums">
                    {attempt.score.timing_offset_ms !== null
                      ? `${attempt.score.timing_offset_ms >= 0 ? "+" : ""}${attempt.score.timing_offset_ms.toFixed(1)} ms`
                      : "—"}
                    {" / "}
                    {attempt.score.timing_sd_ms !== null
                      ? `SD ${attempt.score.timing_sd_ms.toFixed(1)} ms`
                      : "SD —"}
                  </div>
                </div>
                <div
                  className="rounded-lg p-3"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Vibrato / Legato
                  </div>
                  <div className="mt-1 font-mono text-xs font-semibold tabular-nums">
                    {attempt.score.vibrato_score !== null
                      ? `Vib ${attempt.score.vibrato_score.toFixed(1)}`
                      : "Vib —"}
                    {" · "}
                    {attempt.score.legato_evenness !== null
                      ? `Leg ${attempt.score.legato_evenness.toFixed(1)}`
                      : "Leg —"}
                  </div>
                </div>
              </div>
            ) : null}

            {/* Clean Tempo Progression Cue */}
            <div
              className="rounded-lg px-3.5 py-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <span
                className="font-semibold"
                style={{
                  color:
                    attempt.tempoCue.action === "bump_tempo"
                      ? "var(--studio-success)"
                      : attempt.tempoCue.action === "retry_80"
                        ? "var(--studio-warning)"
                        : "var(--studio-accent)",
                }}
              >
                Tempo cue · {attempt.tempoCue.label}:
              </span>{" "}
              <span style={{ color: "var(--studio-ink-secondary)" }}>
                {attempt.tempoCue.reason}
              </span>
            </div>

            {/* Dry-DI Recording Replay */}
            {attempt.hasRecording ? (
              <div
                className="flex flex-col gap-2 rounded-lg p-3.5"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium">
                  <span className="flex items-center gap-2">
                    <Volume2
                      aria-hidden="true"
                      className="h-4 w-4"
                      style={{ color: "var(--studio-accent)" }}
                    />
                    <span>Recorded Dry-DI Replay</span>
                  </span>
                  {attempt.videoRecordingId ? (
                    <Link
                      href={`/video?videoId=${attempt.videoRecordingId}`}
                      onClick={onClose}
                      data-testid="attempt-open-video-link"
                      className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium"
                      style={{
                        backgroundColor: "var(--studio-accent-soft)",
                        border: "1px solid var(--studio-accent)",
                        color: "var(--studio-accent)",
                      }}
                    >
                      <Video aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Review Synced Video &amp; Overlays</span>
                    </Link>
                  ) : null}
                </div>
                <audio
                  controls
                  preload="metadata"
                  src={`/api/attempts/${attempt.id}/audio`}
                  data-testid="attempt-replay-audio"
                  className="w-full"
                />
              </div>
            ) : (
              <div
                className="flex items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-muted)",
                }}
              >
                <span>
                  No WAV recording attached to this scored take (scored from live/fixture analysis).
                </span>
                {attempt.videoRecordingId ? (
                  <Link
                    href={`/video?videoId=${attempt.videoRecordingId}`}
                    onClick={onClose}
                    data-testid="attempt-open-video-link"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium"
                    style={{
                      backgroundColor: "var(--studio-accent-soft)",
                      border: "1px solid var(--studio-accent)",
                      color: "var(--studio-accent)",
                    }}
                  >
                    <Video aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Review Synced Video</span>
                  </Link>
                ) : null}
              </div>
            )}

            {/* Per-Note Result Drilldown */}
            <div>
              <h2 className="m-0 mb-2 text-xs font-semibold">
                Note-Level Measurements ({attempt.noteResults.length})
              </h2>
              {attempt.noteResults.length === 0 ? (
                <p
                  className="m-0 text-xs"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  No individual note results logged for this attempt.
                </p>
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Note-level take measurements"
                  className="studio-table-region max-h-56 overflow-y-auto rounded-lg"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                    <thead>
                      <tr
                        style={{
                          borderBottom: "1px solid var(--studio-border)",
                          color: "var(--studio-ink-muted)",
                        }}
                      >
                        <th scope="col" className="px-3 py-2 font-medium">
                          #
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Status
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Cents Error
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Onset Offset
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          Confidence
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {attempt.noteResults.map((nr, idx) => (
                        <tr
                          key={nr.id}
                          style={{
                            borderBottom: "1px solid var(--studio-border)",
                          }}
                        >
                          <td className="px-3 py-1.5">{idx + 1}</td>
                          <td className="px-3 py-1.5">
                            {nr.detected ? "Detected" : "Missed"}
                          </td>
                          <td className="px-3 py-1.5">
                            {nr.cents_error !== null
                              ? `${nr.cents_error >= 0 ? "+" : ""}${nr.cents_error.toFixed(1)}¢`
                              : "—"}
                          </td>
                          <td className="px-3 py-1.5">
                            {nr.onset_offset_ms !== null
                              ? `${nr.onset_offset_ms >= 0 ? "+" : ""}${nr.onset_offset_ms.toFixed(1)} ms`
                              : "—"}
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            {Math.round(nr.confidence * 100)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
