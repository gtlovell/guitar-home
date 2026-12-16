"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Coins,
  Play,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  applyPassageFixToLesson,
  buildPassageDiff,
  formatUsdCost,
  getBarRangeTimeBounds,
  getTotalLessonBars,
  midiToNoteName,
  stringFretToMidi,
  type AIJobCostEstimate,
  type AIUsage,
  type ApprovedAIProvider,
  type LessonDocument,
  type LessonNote,
  type PassageFixDiff,
  type PracticeCue,
} from "@/core";
import { Fretboard, type FretboardNoteMarker } from "@/components/fretboard/Fretboard";
import {
  ensureStudioAudioContextRunning,
  getStudioAudioContext,
} from "@/lib/audio/audio-context";
import { useTransportStore } from "@/lib/transport/transport-store";

interface ProposeFixApiPayload {
  proposalId: string;
  lessonId: string;
  range: PassageFixDiff["range"];
  beforeNotes: LessonNote[];
  proposedNotes: LessonNote[];
  proposedCues: PracticeCue[];
  diff: PassageFixDiff;
  summary: string;
  provider: ApprovedAIProvider;
  model: string;
  executionMode: "live-api" | "dsp-simulated";
  usageRecord: AIUsage;
  costEstimateUsd: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ProposeFixDialogProps {
  open: boolean;
  lesson: LessonDocument;
  initialStartBar: number;
  initialEndBar: number;
  initialHint?: string;
  onClose: () => void;
  onAcceptFix: (updatedLesson: LessonDocument) => void;
  onUsageLogged?: () => void;
}

const QUICK_HINTS = [
  "Played higher on the B string",
  "Whole-step bend on beat 3",
  "Legato hammer-ons with vibrato",
  "Tight palm-muted funk articulation",
] as const;

/**
 * Schedules plucked Web Audio preview tones for auditioning before vs proposed notes,
 * optionally synchronized alongside the studio transport's loaded song audio.
 */
function schedulePassageAudition(params: {
  notes: readonly LessonNote[];
  startTimeSec: number;
  bpm: number;
  speedPercent: number;
  onEnded: () => void;
}): () => void {
  const ctx = getStudioAudioContext();
  if (!ctx || params.notes.length === 0) {
    params.onEnded();
    return () => undefined;
  }

  const speedRatio = Math.max(0.25, Math.min(1.0, params.speedPercent / 100));
  const beatDurSec = (60 / Math.max(30, params.bpm)) / speedRatio;
  const now = ctx.currentTime + 0.04;
  const activeNodes: AudioScheduledSourceNode[] = [];
  let maxEndSec = 0.25;

  for (const note of params.notes) {
    const relStart = Math.max(0, (note.startTime - params.startTimeSec) / speedRatio);
    const dur = Math.max(0.14, Math.min(2.2, note.durationBeats * beatDurSec));
    const startAt = now + relStart;
    const stopAt = startAt + dur + 0.04;
    if (relStart + dur + 0.08 > maxEndSec) {
      maxEndSec = relStart + dur + 0.08;
    }

    const baseFreq = 440 * Math.pow(2, (note.midiPitch - 69) / 12);
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(baseFreq, startAt);

    // Audible pitch bend ramp when note has `bend` technique
    if (note.techniques.includes("bend") && note.bendSemitones) {
      const targetFreq =
        440 * Math.pow(2, (note.midiPitch + note.bendSemitones - 69) / 12);
      osc.frequency.setValueAtTime(baseFreq, startAt + Math.min(0.08, dur * 0.2));
      osc.frequency.linearRampToValueAtTime(
        targetFreq,
        startAt + Math.min(0.24, dur * 0.55),
      );
    }

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(4400, baseFreq * 5.5), startAt);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(420, baseFreq * 1.6),
      startAt + dur,
    );

    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(0.16, startAt + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startAt);
    osc.stop(stopAt);
    activeNodes.push(osc);
  }

  const timer = window.setTimeout(() => {
    params.onEnded();
  }, Math.round(maxEndSec * 1000));

  return () => {
    window.clearTimeout(timer);
    for (const node of activeNodes) {
      try {
        node.stop();
      } catch {
        // Ignore already-stopped nodes
      }
    }
  };
}

/**
 * Native `<dialog>` AI "Propose Fix" modal (LOV-279) following Modern Web Guidance:
 * - `showModal()`, `closedby="any"` + fallback, level-1 heading, no redundant `role="dialog"`.
 * - Before/after visual diff on BOTH structured tab table AND interactive `<Fretboard />`.
 * - Inline note tweaking, Before/Proposed audio auditioning against song audio,
 *   and clean Accept (pushes to undo history) or Reject.
 */
export function ProposeFixDialog({
  open,
  lesson,
  initialStartBar,
  initialEndBar,
  initialHint = "",
  onClose,
  onAcceptFix,
  onUsageLogged,
}: ProposeFixDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const stopAuditionRef = useRef<(() => void) | null>(null);

  const totalBars = getTotalLessonBars(lesson);
  const [startBar, setStartBar] = useState<number>(initialStartBar);
  const [endBar, setEndBar] = useState<number>(initialEndBar);
  const [userHint, setUserHint] = useState<string>(initialHint);
  const [estimate, setEstimate] = useState<AIJobCostEstimate | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [proposal, setProposal] = useState<ProposeFixApiPayload | null>(null);
  const [editedProposedNotes, setEditedProposedNotes] = useState<LessonNote[]>([]);
  const [fretboardView, setFretboardView] = useState<"proposed" | "before">("proposed");
  const [auditionState, setAuditionState] = useState<"idle" | "before" | "proposed">("idle");

  const speed = useTransportStore((s) => s.speed);
  const hasLoadedAudio = useTransportStore((s) => s.hasLoadedAudio);
  const seek = useTransportStore((s) => s.seek);
  const setPlaying = useTransportStore((s) => s.setPlaying);
  const setLoopBounds = useTransportStore((s) => s.setLoopBounds);
  const setLoopEnabled = useTransportStore((s) => s.setLoopEnabled);

  const auditionStateRef = useRef(auditionState);
  auditionStateRef.current = auditionState;
  const hasLoadedAudioRef = useRef(hasLoadedAudio);
  hasLoadedAudioRef.current = hasLoadedAudio;

  const stopAudition = useCallback(() => {
    if (stopAuditionRef.current) {
      stopAuditionRef.current();
      stopAuditionRef.current = null;
    }
    if (hasLoadedAudioRef.current && auditionStateRef.current !== "idle") {
      setPlaying(false);
    }
    setAuditionState("idle");
  }, [setPlaying]);

  // Sync dialog open/close state cleanly without resetting proposal during audition playback
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setStartBar(Math.max(1, Math.min(totalBars, initialStartBar)));
      setEndBar(
        Math.max(
          Math.max(1, Math.min(totalBars, initialStartBar)),
          Math.min(totalBars, initialEndBar),
        ),
      );
      setUserHint(initialHint);
      setProposal(null);
      setEditedProposedNotes([]);
      setErrorText(null);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      stopAudition();
      if (dialog.open) {
        dialog.close();
      }
    }
  }, [open, initialStartBar, initialEndBar, initialHint, totalBars, stopAudition]);

  // Native close listener + light-dismiss fallback for browsers without closedby="any"
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      stopAudition();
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
  }, [onClose, stopAudition]);

  // Estimate cost whenever bar range or hint changes while open
  const rangeBounds = useMemo(
    () => getBarRangeTimeBounds(startBar, endBar, lesson.tempoMap),
    [startBar, endBar, lesson.tempoMap],
  );
  const beatsPerBar = lesson.tempoMap.timeSignature[0] || 4;
  const currentPassageNotes = useMemo(() => {
    const sBeat = (rangeBounds.startBar - 1) * beatsPerBar;
    const eBeat = rangeBounds.endBar * beatsPerBar;
    return lesson.notes.filter(
      (n) => n.startBeat >= sBeat - 1e-4 && n.startBeat < eBeat - 1e-4,
    );
  }, [lesson.notes, rangeBounds, beatsPerBar]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch("/api/ai/estimate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "propose_fix",
        durationSeconds: Math.max(0.5, rangeBounds.endTime - rangeBounds.startTime),
        noteCount: Math.max(1, currentPassageNotes.length),
        hintLength: userHint.length,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { estimate?: AIJobCostEstimate } | null) => {
        if (!cancelled && data?.estimate) {
          setEstimate(data.estimate);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [open, rangeBounds, currentPassageNotes.length, userHint.length]);

  const handleGenerateProposal = async () => {
    setIsLoading(true);
    setErrorText(null);
    stopAudition();
    try {
      const res = await fetch(`/api/lessons/${lesson.id}/propose-fix`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startBar,
          endBar,
          userHint: userHint.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as
        | ProposeFixApiPayload
        | { error?: string };

      if (!res.ok || !("proposalId" in data)) {
        throw new Error(
          ("error" in data && data.error) || "Failed to generate tab fix proposal",
        );
      }

      setProposal(data);
      setEditedProposedNotes(data.proposedNotes);
      setFretboardView("proposed");
      onUsageLogged?.();
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "Failed to propose fix",
      );
    } finally {
      setIsLoading(false);
    }
  };

  // Live recomputed diff as user tweaks proposed notes inline
  const liveDiff = useMemo(() => {
    if (!proposal) return null;
    return buildPassageDiff(
      proposal.beforeNotes,
      editedProposedNotes,
      proposal.range,
    );
  }, [proposal, editedProposedNotes]);

  const handleTweakNote = (
    noteId: string,
    patch: { string?: number; fret?: number },
  ) => {
    setEditedProposedNotes((prev) =>
      prev.map((note) => {
        if (note.id !== noteId) return note;
        const nextString = Math.max(
          1,
          Math.min(lesson.tuning.length, patch.string ?? note.string),
        );
        const nextFret = Math.max(0, Math.min(24, patch.fret ?? note.fret));
        return {
          ...note,
          string: nextString,
          fret: nextFret,
          midiPitch: stringFretToMidi(
            nextString,
            nextFret,
            lesson.tuning,
            lesson.capo,
          ),
          confidence: 1,
          fingeringSource: "visible" as const,
        };
      }),
    );
  };

  const handleAudition = async (which: "before" | "proposed") => {
    if (!proposal) return;
    if (auditionState === which) {
      stopAudition();
      return;
    }

    stopAudition();
    await ensureStudioAudioContextRunning();

    const targetNotes =
      which === "before" ? proposal.beforeNotes : editedProposedNotes;
    setAuditionState(which);

    // Sync song audio transport to the passage bounds when song audio is loaded
    if (hasLoadedAudio) {
      setLoopBounds(proposal.range.startTime, proposal.range.endTime);
      setLoopEnabled(true);
      seek(proposal.range.startTime);
      setPlaying(true);
    }

    stopAuditionRef.current = schedulePassageAudition({
      notes: targetNotes,
      startTimeSec: proposal.range.startTime,
      bpm: lesson.tempoMap.bpmEstimate,
      speedPercent: speed,
      onEnded: () => {
        stopAuditionRef.current = null;
        if (hasLoadedAudio) {
          setPlaying(false);
        }
        setAuditionState("idle");
      },
    });
  };

  const handleAccept = () => {
    if (!proposal) return;
    stopAudition();
    const updatedLesson = applyPassageFixToLesson(
      lesson,
      {
        startBeat: proposal.range.startBeat,
        endBeat: proposal.range.endBeat,
      },
      editedProposedNotes,
      proposal.proposedCues,
      {
        additionalCostUsd: proposal.costEstimateUsd,
        modelUsed: `${proposal.provider}:${proposal.model}`,
      },
    );
    onAcceptFix(updatedLesson);
    onClose();
  };

  const fretboardNotes: FretboardNoteMarker[] = useMemo(() => {
    if (!proposal) return [];
    const list =
      fretboardView === "proposed" ? editedProposedNotes : proposal.beforeNotes;
    return list.map((n) => ({
      id: n.id,
      string: n.string,
      fret: n.fret,
      midiPitch: n.midiPitch,
      leftFinger: n.leftFinger,
      rightFinger: n.rightFinger,
      fingeringSource: n.fingeringSource,
      confidence: n.confidence,
      techniques: n.techniques,
      bendSemitones: n.bendSemitones,
    }));
  }, [proposal, fretboardView, editedProposedNotes]);

  const dialogProps = {
    closedby: "any",
  } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="propose-fix-dialog-title"
      data-testid="propose-fix-dialog"
      className="studio-dialog"
      style={{ maxInlineSize: "min(62rem, calc(100vw - 2rem))" }}
      {...dialogProps}
    >
      <div className="flex max-h-[85dvh] flex-col">
        {/* Header */}
        <div
          className="flex items-start justify-between gap-4 px-5 py-4"
          style={{ borderBottom: "1px solid var(--studio-border)" }}
        >
          <div className="min-w-0">
            <h1
              id="propose-fix-dialog-title"
              className="m-0 flex items-center gap-2 text-base font-semibold tracking-tight"
            >
              <Sparkles
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-primary-text)" }}
              />
              <span>AI Propose Fix — Passage Tab Correction</span>
            </h1>
            <p
              className="m-0 mt-1 text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Select a bar range, add an optional fingering or articulation hint,
              compare before/after on tab &amp; fretboard, and audition before
              accepting.
            </p>
          </div>
          <form method="dialog">
            <button
              type="submit"
              aria-label="Close Propose Fix dialog"
              data-testid="propose-fix-close-btn"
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

        {/* Scrollable Body */}
        <div className="flex flex-col gap-4 overflow-y-auto p-5">
          {/* Bar Range + Optional User Hint Form */}
          <div
            className="flex flex-col gap-3 rounded-lg p-4"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-xs">
                <span style={{ color: "var(--studio-ink-muted)" }}>
                  Start Bar
                </span>
                <input
                  type="number"
                  data-testid="propose-fix-start-bar"
                  min={1}
                  max={totalBars}
                  value={startBar}
                  onChange={(e) => {
                    const v = Math.max(
                      1,
                      Math.min(totalBars, Number(e.target.value) || 1),
                    );
                    setStartBar(v);
                    if (endBar < v) setEndBar(v);
                  }}
                  className="h-8 w-20 rounded-md px-2 font-mono text-xs tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-ink)",
                  }}
                />
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span style={{ color: "var(--studio-ink-muted)" }}>End Bar</span>
                <input
                  type="number"
                  data-testid="propose-fix-end-bar"
                  min={startBar}
                  max={totalBars}
                  value={endBar}
                  onChange={(e) => {
                    const v = Math.max(
                      startBar,
                      Math.min(totalBars, Number(e.target.value) || startBar),
                    );
                    setEndBar(v);
                  }}
                  className="h-8 w-20 rounded-md px-2 font-mono text-xs tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-ink)",
                  }}
                />
              </label>

              <label className="flex min-w-[240px] flex-1 flex-col gap-1 text-xs">
                <span style={{ color: "var(--studio-ink-muted)" }}>
                  Optional Guitarist Hint
                </span>
                <input
                  type="text"
                  autoFocus
                  data-testid="propose-fix-hint-input"
                  value={userHint}
                  onChange={(e) => setUserHint(e.target.value)}
                  placeholder='e.g. "played higher on the B string" or "whole-step bend on beat 3"'
                  className="h-8 rounded-md px-2.5 text-xs"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-ink)",
                  }}
                />
              </label>

              <button
                type="button"
                disabled={isLoading || currentPassageNotes.length === 0}
                onClick={() => void handleGenerateProposal()}
                data-testid="run-propose-fix-btn"
                className="inline-flex h-8 items-center gap-1.5 rounded-md px-3.5 text-xs font-semibold disabled:opacity-45"
                style={{
                  backgroundColor: "var(--studio-primary)",
                  color: "var(--studio-primary-fg)",
                }}
              >
                <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{isLoading ? "Generating Fix..." : "Propose Fix"}</span>
              </button>
            </div>

            {/* Quick Hint Chips + Pre-flight Cost Estimate */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_HINTS.map((hintText) => (
                  <button
                    key={hintText}
                    type="button"
                    onClick={() => setUserHint(hintText)}
                    className="rounded-full px-2 py-0.5 text-[11px]"
                    style={{
                      backgroundColor: "var(--studio-rail)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink-secondary)",
                    }}
                  >
                    {hintText}
                  </button>
                ))}
              </div>

              {estimate ? (
                <span
                  data-testid="propose-fix-cost-estimate"
                  className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums"
                  style={{ color: "var(--studio-primary-text)" }}
                >
                  <Coins aria-hidden="true" className="h-3 w-3" />
                  Est. {formatUsdCost(estimate.estimatedCostUsd)} (
                  {estimate.provider}/{estimate.model} ·{" "}
                  {currentPassageNotes.length} notes)
                </span>
              ) : null}
            </div>
          </div>

          {errorText ? (
            <div
              role="alert"
              data-testid="propose-fix-error"
              className="rounded-lg px-3.5 py-2.5 text-xs"
              style={{
                backgroundColor: "oklch(0.22 0.06 25)",
                border: "1px solid var(--studio-danger)",
                color: "var(--studio-ink)",
              }}
            >
              {errorText}
            </div>
          ) : null}

          {/* Before / After Proposal Review, Diff Table, Fretboard Diff & Auditioning */}
          {proposal && liveDiff ? (
            <div className="flex flex-col gap-4" data-testid="propose-fix-review">
              {/* Summary + Cost + Audition Controls */}
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                }}
              >
                <div className="min-w-0 flex-1">
                  <div
                    data-testid="propose-fix-summary"
                    className="text-xs font-semibold"
                  >
                    {proposal.summary}
                  </div>
                  <div
                    data-testid="propose-fix-usage-badge"
                    className="mt-1 font-mono text-[11px] tabular-nums"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {proposal.provider}/{proposal.model} · Logged{" "}
                    {formatUsdCost(proposal.costEstimateUsd)} (
                    {proposal.inputTokens}/{proposal.outputTokens} tokens) ·{" "}
                    {liveDiff.modifiedCount} modified, {liveDiff.addedCount} added,{" "}
                    {liveDiff.removedCount} removed
                  </div>
                </div>

                {/* Before / Proposed Auditioning Buttons */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="audition-before-btn"
                    onClick={() => void handleAudition("before")}
                    aria-pressed={auditionState === "before"}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
                    style={{
                      backgroundColor:
                        auditionState === "before"
                          ? "var(--studio-surface-hover)"
                          : "var(--studio-rail)",
                      border: `1px solid ${
                        auditionState === "before"
                          ? "var(--studio-warning)"
                          : "var(--studio-border-strong)"
                      }`,
                      color:
                        auditionState === "before"
                          ? "var(--studio-warning)"
                          : "var(--studio-ink)",
                    }}
                  >
                    {auditionState === "before" ? (
                      <Square aria-hidden="true" className="h-3 w-3" />
                    ) : (
                      <Play aria-hidden="true" className="h-3 w-3" />
                    )}
                    <span>
                      {auditionState === "before"
                        ? "Stop Before"
                        : "Audition Before"}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="audition-proposed-btn"
                    onClick={() => void handleAudition("proposed")}
                    aria-pressed={auditionState === "proposed"}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
                    style={{
                      backgroundColor:
                        auditionState === "proposed"
                          ? "var(--studio-accent-soft)"
                          : "var(--studio-rail)",
                      border: `1px solid ${
                        auditionState === "proposed"
                          ? "var(--studio-accent)"
                          : "var(--studio-border-strong)"
                      }`,
                      color:
                        auditionState === "proposed"
                          ? "var(--studio-accent)"
                          : "var(--studio-ink)",
                    }}
                  >
                    {auditionState === "proposed" ? (
                      <Square aria-hidden="true" className="h-3 w-3" />
                    ) : (
                      <Play aria-hidden="true" className="h-3 w-3" />
                    )}
                    <span>
                      {auditionState === "proposed"
                        ? "Stop Proposed"
                        : "Audition Proposed"}
                    </span>
                  </button>
                </div>
              </div>

              {/* Before / After Visual Tab Diff Table with Inline Tweak Inputs */}
              <div
                tabIndex={0}
                role="region"
                aria-label="Before and after tab diff"
                className="studio-table-region max-h-60 overflow-y-auto rounded-lg"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <table
                  data-testid="propose-fix-diff-table"
                  className="w-full border-collapse text-left font-mono text-[11px] tabular-nums"
                >
                  <thead
                    className="sticky top-0"
                    style={{
                      backgroundColor: "var(--studio-rail)",
                      borderBottom: "1px solid var(--studio-border)",
                      color: "var(--studio-ink-muted)",
                    }}
                  >
                    <tr>
                      <th scope="col" className="px-2.5 py-2 font-medium">
                        Beat
                      </th>
                      <th scope="col" className="px-2.5 py-2 font-medium">
                        Status
                      </th>
                      <th scope="col" className="px-2.5 py-2 font-medium">
                        Before
                      </th>
                      <th scope="col" className="px-2.5 py-2 font-medium">
                        Proposed (Tweak Str/Fret)
                      </th>
                      <th scope="col" className="px-2.5 py-2 font-medium">
                        Diff Summary
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {liveDiff.items.map((item, idx) => {
                      const beat =
                        item.after?.startBeat ?? item.before?.startBeat ?? 0;
                      const badgeColor =
                        item.kind === "modified"
                          ? "var(--studio-primary-text)"
                          : item.kind === "added"
                            ? "var(--studio-success)"
                            : item.kind === "removed"
                              ? "var(--studio-danger)"
                              : "var(--studio-ink-muted)";

                      return (
                        <tr
                          key={`${item.after?.id ?? item.before?.id ?? idx}`}
                          data-testid={`propose-fix-diff-row-${idx}`}
                          style={{
                            borderBottom: "1px solid var(--studio-border)",
                            backgroundColor:
                              item.kind === "modified"
                                ? "oklch(0.18 0.03 45 / 0.35)"
                                : "transparent",
                          }}
                        >
                          <td className="px-2.5 py-1.5">{beat.toFixed(2)}</td>
                          <td
                            className="px-2.5 py-1.5 uppercase"
                            style={{ color: badgeColor }}
                          >
                            {item.kind}
                          </td>
                          <td
                            className="px-2.5 py-1.5"
                            style={{ color: "var(--studio-ink-secondary)" }}
                          >
                            {item.before ? (
                              <span>
                                S{item.before.string}/F{item.before.fret} (
                                {midiToNoteName(item.before.midiPitch)}){" "}
                                {item.before.techniques.length > 0
                                  ? `[${item.before.techniques.join(",")}]`
                                  : ""}{" "}
                                {Math.round(item.before.confidence * 100)}%
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-2.5 py-1.5">
                            {item.after ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <label className="inline-flex items-center gap-0.5">
                                  <span>S</span>
                                  <input
                                    type="number"
                                    aria-label={`Proposed string for beat ${beat.toFixed(2)}`}
                                    min={1}
                                    max={lesson.tuning.length}
                                    value={item.after.string}
                                    onChange={(e) =>
                                      handleTweakNote(item.after!.id, {
                                        string: Number(e.target.value),
                                      })
                                    }
                                    className="h-6 w-11 rounded px-1 text-[11px]"
                                    style={{
                                      backgroundColor: "var(--studio-surface)",
                                      border: "1px solid var(--studio-border)",
                                      color: "var(--studio-ink)",
                                    }}
                                  />
                                </label>
                                <label className="inline-flex items-center gap-0.5">
                                  <span>F</span>
                                  <input
                                    type="number"
                                    aria-label={`Proposed fret for beat ${beat.toFixed(2)}`}
                                    min={0}
                                    max={24}
                                    value={item.after.fret}
                                    onChange={(e) =>
                                      handleTweakNote(item.after!.id, {
                                        fret: Number(e.target.value),
                                      })
                                    }
                                    className="h-6 w-12 rounded px-1 text-[11px]"
                                    style={{
                                      backgroundColor: "var(--studio-surface)",
                                      border: "1px solid var(--studio-border)",
                                      color: "var(--studio-ink)",
                                    }}
                                  />
                                </label>
                                <span style={{ color: "var(--studio-accent)" }}>
                                  {midiToNoteName(item.after.midiPitch)}
                                </span>
                                {item.after.techniques.length > 0 ? (
                                  <span
                                    style={{
                                      color: "var(--studio-primary-text)",
                                    }}
                                  >
                                    [{item.after.techniques.join(",")}]
                                  </span>
                                ) : null}
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td
                            className="px-2.5 py-1.5"
                            style={{ color: "var(--studio-ink-secondary)" }}
                          >
                            {item.changes.length > 0
                              ? item.changes.join(" · ")
                              : "No change"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Before / After Interactive Fretboard Diff */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-xs font-medium"
                    style={{ color: "var(--studio-ink-secondary)" }}
                  >
                    Fretboard Position Comparison
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="diff-fretboard-before-btn"
                      aria-pressed={fretboardView === "before"}
                      onClick={() => setFretboardView("before")}
                      className="rounded px-2.5 py-1 text-[11px] font-medium"
                      style={{
                        backgroundColor:
                          fretboardView === "before"
                            ? "var(--studio-surface-hover)"
                            : "var(--studio-rail)",
                        border: `1px solid ${
                          fretboardView === "before"
                            ? "var(--studio-warning)"
                            : "var(--studio-border)"
                        }`,
                        color: "var(--studio-ink)",
                      }}
                    >
                      Before ({proposal.beforeNotes.length})
                    </button>
                    <button
                      type="button"
                      data-testid="diff-fretboard-proposed-btn"
                      aria-pressed={fretboardView === "proposed"}
                      onClick={() => setFretboardView("proposed")}
                      className="rounded px-2.5 py-1 text-[11px] font-medium"
                      style={{
                        backgroundColor:
                          fretboardView === "proposed"
                            ? "var(--studio-accent-soft)"
                            : "var(--studio-rail)",
                        border: `1px solid ${
                          fretboardView === "proposed"
                            ? "var(--studio-accent)"
                            : "var(--studio-border)"
                        }`,
                        color:
                          fretboardView === "proposed"
                            ? "var(--studio-accent)"
                            : "var(--studio-ink)",
                      }}
                    >
                      Proposed ({editedProposedNotes.length})
                    </button>
                  </div>
                </div>

                <Fretboard
                  title={
                    fretboardView === "proposed"
                      ? `Proposed Passage — Bars ${proposal.range.startBar}–${proposal.range.endBar}`
                      : `Original Passage — Bars ${proposal.range.startBar}–${proposal.range.endBar}`
                  }
                  tuning={lesson.tuning}
                  capo={lesson.capo}
                  startFret={0}
                  endFret={24}
                  activeNotes={fretboardNotes}
                  upcomingNotes={[]}
                  showNoteNames
                />
              </div>

              {/* Accept / Reject Footer */}
              <div
                className="flex flex-wrap items-center justify-end gap-2 pt-2"
                style={{ borderTop: "1px solid var(--studio-border)" }}
              >
                <button
                  type="button"
                  data-testid="reject-propose-fix-btn"
                  onClick={() => {
                    stopAudition();
                    onClose();
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-ink)",
                  }}
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Reject</span>
                </button>

                <button
                  type="button"
                  data-testid="accept-propose-fix-btn"
                  onClick={handleAccept}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold"
                  style={{
                    backgroundColor: "var(--studio-success)",
                    color: "#09090b",
                  }}
                >
                  <Check aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Accept Fix (Undoable)</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
