"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Hand,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  analyzeTempoDrift,
  computeTapTempoBpm,
  getDownbeats,
  type BeatEditRippleMode,
  type TempoMap,
} from "@/core";
import type {
  ProcessingJobSnapshot,
  TempoMapOverrideRequest,
} from "@/lib/processing/processing-service";

export interface BeatGridPanelProps {
  tempoMap: TempoMap | null;
  activeJob: ProcessingJobSnapshot | null;
  snapLoopToBars: boolean;
  onDetectBeats: () => void;
  onToggleSnapLoopToBars: () => void;
  onApplyOverride: (override: TempoMapOverrideRequest) => Promise<void>;
}

const TIME_SIGNATURES = ["4/4", "3/4", "6/8", "5/4", "7/8"] as const;

export function BeatGridPanel({
  tempoMap,
  activeJob,
  snapLoopToBars,
  onDetectBeats,
  onToggleSnapLoopToBars,
  onApplyOverride,
}: BeatGridPanelProps) {
  const [bpmDraft, setBpmDraft] = useState<string>("");
  const [isSaving, setIsSaving] = useState(false);
  const tapTimesRef = useRef<number[]>([]);
  const [tapFeedback, setTapFeedback] = useState<string | null>(null);
  const [selectedBeatIdx, setSelectedBeatIdx] = useState<number>(0);
  const [rippleMode, setRippleMode] = useState<BeatEditRippleMode>("none");
  const [exactTimeDraft, setExactTimeDraft] = useState<string>("");

  const isRunning =
    activeJob !== null &&
    (activeJob.status === "queued" || activeJob.status === "running");

  const downbeats = tempoMap ? getDownbeats(tempoMap.beats_json) : [];
  const firstDownbeatTime = downbeats[0]?.time ?? 0;

  const driftSummary = useMemo(
    () =>
      tempoMap
        ? analyzeTempoDrift(tempoMap.beats_json, tempoMap.bpm_estimate)
        : null,
    [tempoMap],
  );

  const clampedBeatIdx =
    tempoMap && tempoMap.beats_json.length > 0
      ? Math.max(0, Math.min(tempoMap.beats_json.length - 1, selectedBeatIdx))
      : 0;
  const selectedBeatPoint = driftSummary?.points[clampedBeatIdx] ?? null;

  useEffect(() => {
    if (selectedBeatPoint) {
      setExactTimeDraft(selectedBeatPoint.time.toFixed(3));
    }
  }, [selectedBeatPoint]);

  const runOverride = async (override: TempoMapOverrideRequest) => {
    setIsSaving(true);
    try {
      await onApplyOverride(override);
    } finally {
      setIsSaving(false);
    }
  };

  const handleTapTempo = () => {
    const now = performance.now();
    const prev = tapTimesRef.current;
    // Reset tap history after 2.5s pause
    const last = prev[prev.length - 1];
    const next = last !== undefined && now - last > 2500 ? [now] : [...prev, now];
    tapTimesRef.current = next.slice(-8);

    const tappedBpm = computeTapTempoBpm(tapTimesRef.current);
    if (tappedBpm !== null) {
      setBpmDraft(String(tappedBpm));
      setTapFeedback(`Tapped ${tappedBpm} BPM`);
      void runOverride({ bpmOverride: tappedBpm });
    } else {
      setTapFeedback("Tap again...");
    }
  };

  return (
    <section
      aria-label="Beat grid and TempoMap controls"
      data-testid="beat-grid-panel"
      className="flex flex-col gap-3 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span
            className="flex h-8 w-8 items-center justify-center rounded-lg"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-accent)",
            }}
          >
            <Activity aria-hidden="true" className="h-4 w-4" />
          </span>
          <div>
            <h2 className="m-0 text-sm font-semibold">
              Beat Grid &amp; TempoMap
            </h2>
            <p
              className="m-0 font-mono text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {tempoMap ? (
                <span data-testid="tempo-map-summary">
                  {tempoMap.bpm_estimate.toFixed(1)} BPM · {tempoMap.time_signature}{" "}
                  · {downbeats.length} bars · {tempoMap.beats_json.length} beats
                  {driftSummary && driftSummary.hasTempoDrift ? (
                    <span
                      data-testid="tempo-drift-badge"
                      className="ml-2 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{
                        backgroundColor: "var(--studio-accent-soft)",
                        color: "var(--studio-accent)",
                      }}
                    >
                      Drift {driftSummary.minBpm.toFixed(1)}–{driftSummary.maxBpm.toFixed(1)} BPM (±
                      {(driftSummary.driftRangeBpm / 2).toFixed(1)})
                    </span>
                  ) : (
                    <span
                      data-testid="tempo-drift-badge"
                      className="ml-2 rounded px-1.5 py-0.5 text-[10px]"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        color: "var(--studio-ink-muted)",
                      }}
                    >
                      Steady grid
                    </span>
                  )}
                </span>
              ) : (
                "No TempoMap yet — run Beat This! / local DSP beat tracking"
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onDetectBeats}
            disabled={isRunning || isSaving}
            data-testid="detect-beats-btn"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-accent)",
              color: "var(--studio-bg)",
            }}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              {isRunning
                ? `Tracking (${activeJob?.progress ?? 0}%)`
                : tempoMap
                  ? "Re-Detect Beats"
                  : "Detect Beats & Bars"}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleSnapLoopToBars}
            disabled={!tempoMap}
            aria-pressed={snapLoopToBars}
            data-testid="beat-grid-snap-toggle"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-40"
            style={{
              backgroundColor:
                snapLoopToBars && tempoMap
                  ? "var(--studio-primary)"
                  : "var(--studio-rail)",
              border: `1px solid ${
                snapLoopToBars && tempoMap
                  ? "var(--studio-primary)"
                  : "var(--studio-border-strong)"
              }`,
              color:
                snapLoopToBars && tempoMap
                  ? "var(--studio-primary-fg)"
                  : "var(--studio-ink)",
            }}
          >
            <Check aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Snap Loop to Bars</span>
          </button>
        </div>
      </div>

      {/* Live beat-tracking job progress */}
      {isRunning ? (
        <div
          data-testid="beat-job-progress"
          className="flex flex-col gap-1.5 rounded-lg p-2.5"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between text-xs">
            <span>{activeJob?.stage || "Tracking beats..."}</span>
            <span className="font-mono tabular-nums">
              {activeJob?.progress ?? 0}%
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: "var(--studio-surface-hover)" }}
          >
            <div
              className="h-full rounded-full transition-all duration-200"
              style={{
                width: `${Math.max(6, activeJob?.progress ?? 0)}%`,
                backgroundColor: "var(--studio-accent)",
              }}
            />
          </div>
        </div>
      ) : null}

      {/* Manual downbeat offset / BPM tap / half-double override controls */}
      <div
        className="flex flex-wrap items-center gap-2 rounded-lg p-2.5 text-xs"
        style={{
          backgroundColor: "var(--studio-rail)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex items-center gap-1.5">
          <label
            htmlFor="manual-bpm-input"
            className="font-mono text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            BPM
          </label>
          <input
            id="manual-bpm-input"
            type="number"
            data-testid="tempo-map-bpm-input"
            min={30}
            max={300}
            step={0.5}
            placeholder={
              tempoMap ? String(Math.round(tempoMap.bpm_estimate)) : "120"
            }
            value={bpmDraft}
            onChange={(e) => setBpmDraft(e.target.value)}
            className="h-7 w-18 rounded px-2 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          />
          <button
            type="button"
            disabled={isSaving || !bpmDraft}
            data-testid="tempo-map-apply-bpm"
            onClick={() => {
              const val = Number(bpmDraft);
              if (Number.isFinite(val) && val >= 30 && val <= 300) {
                void runOverride({ bpmOverride: val });
              }
            }}
            className="h-7 rounded px-2 text-xs font-medium disabled:opacity-40"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            Set
          </button>
        </div>

        <button
          type="button"
          onClick={handleTapTempo}
          data-testid="tempo-map-tap-btn"
          className="inline-flex h-7 items-center gap-1 rounded px-2.5 text-xs font-medium"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border-strong)",
            color: "var(--studio-primary-text)",
          }}
        >
          <Hand aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{tapFeedback ?? "Tap Tempo"}</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!tempoMap || isSaving}
            data-testid="tempo-map-half-time"
            onClick={() => void runOverride({ halfDoubleFactor: 0.5 })}
            className="h-7 rounded px-2 font-mono text-[11px] disabled:opacity-40"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
            title="Halve detected tempo (fix double-time guess)"
          >
            0.5x
          </button>
          <button
            type="button"
            disabled={!tempoMap || isSaving}
            data-testid="tempo-map-double-time"
            onClick={() => void runOverride({ halfDoubleFactor: 2 })}
            className="h-7 rounded px-2 font-mono text-[11px] disabled:opacity-40"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
            title="Double detected tempo (fix half-time guess)"
          >
            2x
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <label
            htmlFor="tempo-map-timesig"
            className="font-mono text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Meter
          </label>
          <select
            id="tempo-map-timesig"
            data-testid="tempo-map-timesig"
            value={tempoMap?.time_signature ?? "4/4"}
            disabled={isSaving}
            onChange={(e) => void runOverride({ timeSignature: e.target.value })}
            className="h-7 rounded px-1.5 font-mono text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {TIME_SIGNATURES.map((sig) => (
              <option key={sig} value={sig}>
                {sig}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1">
          <span
            className="font-mono text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Bar 1:
          </span>
          <button
            type="button"
            disabled={!tempoMap || isSaving}
            data-testid="tempo-map-nudge-minus"
            onClick={() =>
              void runOverride({
                downbeatOffsetSeconds: Math.max(0, firstDownbeatTime - 0.01),
              })
            }
            className="h-7 rounded px-2 font-mono text-[11px] disabled:opacity-40"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            -10ms
          </button>
          <button
            type="button"
            disabled={!tempoMap || isSaving}
            data-testid="tempo-map-nudge-plus"
            onClick={() =>
              void runOverride({
                downbeatOffsetSeconds: firstDownbeatTime + 0.01,
              })
            }
            className="h-7 rounded px-2 font-mono text-[11px] disabled:opacity-40"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            +10ms
          </button>
          <button
            type="button"
            disabled={!tempoMap || isSaving}
            data-testid="tempo-map-shift-downbeat"
            onClick={() => void runOverride({ beatPhaseShift: 1 })}
            className="inline-flex h-7 items-center gap-1 rounded px-2 font-mono text-[11px] disabled:opacity-40"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
            title="Rotate bar 1 downbeat forward by 1 beat"
          >
            <ArrowLeftRight aria-hidden="true" className="h-3 w-3" />
            <span>Shift Bar 1</span>
          </button>
        </div>
      </div>

      {/* M12 (LOV-285): Individual Beat Marker Nudge / Edit UI for Tempo-Drift Tightening */}
      {tempoMap && driftSummary && driftSummary.points.length > 0 ? (
        <div
          data-testid="beat-grid-editor"
          className="flex flex-col gap-2.5 rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Beat Marker Editor (Smart Metronome &amp; alphaTab Sync)
              </span>
              {selectedBeatPoint ? (
                <span
                  data-testid="selected-beat-info"
                  className="rounded px-2 py-0.5 font-mono text-[11px] tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-accent)",
                    color: "var(--studio-accent)",
                  }}
                >
                  Bar {selectedBeatPoint.bar} · Beat {selectedBeatPoint.beat} ·{" "}
                  {selectedBeatPoint.time.toFixed(3)}s ·{" "}
                  {selectedBeatPoint.localBpm.toFixed(1)} BPM
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5">
              <label
                htmlFor="beat-nudge-ripple-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Ripple
              </label>
              <select
                id="beat-nudge-ripple-select"
                data-testid="beat-nudge-ripple"
                value={rippleMode}
                onChange={(e) => setRippleMode(e.target.value as BeatEditRippleMode)}
                className="h-7 rounded px-1.5 font-mono text-[11px]"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="none">Single Beat</option>
                <option value="interpolate_bar">Interpolate Bar</option>
                <option value="shift_following">Shift Following</option>
              </select>
            </div>
          </div>

          {/* Clickable beat timeline strip */}
          <div
            className="flex items-center gap-1 overflow-x-auto pb-1"
            role="listbox"
            aria-label="TempoMap beat markers"
          >
            {driftSummary.points.slice(0, 64).map((pt) => {
              const isSelected = pt.index === clampedBeatIdx;
              const isDownbeat = pt.beat === 1;
              const isDrifted = Math.abs(pt.deltaFromMeanBpm) >= 2.0;
              return (
                <button
                  key={`${pt.index}-${pt.bar}-${pt.beat}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-testid={`beat-marker-chip-${pt.index}`}
                  onClick={() => setSelectedBeatIdx(pt.index)}
                  className="flex shrink-0 flex-col items-center rounded px-2 py-1 font-mono text-[10px] tabular-nums transition-colors"
                  style={{
                    backgroundColor: isSelected
                      ? "var(--studio-accent)"
                      : isDownbeat
                        ? "var(--studio-surface-hover)"
                        : "var(--studio-surface)",
                    border: `1px solid ${
                      isSelected
                        ? "var(--studio-accent)"
                        : isDrifted
                          ? "var(--studio-warning)"
                          : "var(--studio-border)"
                    }`,
                    color: isSelected
                      ? "var(--studio-bg)"
                      : isDownbeat
                        ? "var(--studio-ink)"
                        : "var(--studio-ink-secondary)",
                  }}
                  title={`Bar ${pt.bar} Beat ${pt.beat} · ${pt.time.toFixed(3)}s · ${pt.localBpm.toFixed(1)} BPM`}
                >
                  <span className="font-semibold">
                    {isDownbeat ? `B${pt.bar}` : `${pt.bar}.${pt.beat}`}
                  </span>
                  <span className="text-[9px] opacity-80">
                    {Math.round(pt.localBpm)}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Selected beat nudge, exact time & insert/delete controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={clampedBeatIdx <= 0 || isSaving}
                onClick={() => setSelectedBeatIdx((i) => Math.max(0, i - 1))}
                aria-label="Previous beat marker"
                className="flex h-7 w-7 items-center justify-center rounded disabled:opacity-40"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={
                  clampedBeatIdx >= driftSummary.points.length - 1 || isSaving
                }
                onClick={() =>
                  setSelectedBeatIdx((i) =>
                    Math.min(driftSummary.points.length - 1, i + 1),
                  )
                }
                aria-label="Next beat marker"
                className="flex h-7 w-7 items-center justify-center rounded disabled:opacity-40"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
              </button>

              {(
                [
                  { delta: -0.025, label: "-25ms", testId: "beat-nudge-minus-25" },
                  { delta: -0.005, label: "-5ms", testId: "beat-nudge-minus-5" },
                  { delta: 0.005, label: "+5ms", testId: "beat-nudge-plus-5" },
                  { delta: 0.025, label: "+25ms", testId: "beat-nudge-plus-25" },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.testId}
                  type="button"
                  disabled={isSaving}
                  data-testid={btn.testId}
                  onClick={() =>
                    void runOverride({
                      beatEdit: {
                        action: "nudge",
                        beatIndex: clampedBeatIdx,
                        deltaSeconds: btn.delta,
                        ripple: rippleMode,
                      },
                    })
                  }
                  className="h-7 rounded px-2 font-mono text-[11px] font-medium disabled:opacity-40"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-ink)",
                  }}
                >
                  {btn.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <label
                htmlFor="beat-exact-time-input"
                className="font-mono text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Sec
              </label>
              <input
                id="beat-exact-time-input"
                data-testid="beat-exact-time-input"
                type="number"
                step={0.005}
                min={0}
                value={exactTimeDraft}
                onChange={(e) => setExactTimeDraft(e.target.value)}
                className="h-7 w-20 rounded px-1.5 font-mono text-xs tabular-nums"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              />
              <button
                type="button"
                disabled={isSaving}
                data-testid="beat-exact-time-apply"
                onClick={() => {
                  const val = Number(exactTimeDraft);
                  if (Number.isFinite(val) && val >= 0) {
                    void runOverride({
                      beatEdit: {
                        action: "set_time",
                        beatIndex: clampedBeatIdx,
                        timeSeconds: val,
                        ripple: rippleMode,
                      },
                    });
                  }
                }}
                className="h-7 rounded px-2 text-[11px] font-medium disabled:opacity-40"
                style={{
                  backgroundColor: "var(--studio-primary)",
                  color: "var(--studio-primary-fg)",
                }}
              >
                Move Beat
              </button>

              <button
                type="button"
                disabled={isSaving || !selectedBeatPoint}
                data-testid="beat-insert-btn"
                onClick={() => {
                  if (!selectedBeatPoint) return;
                  const nextPt = driftSummary.points[clampedBeatIdx + 1];
                  const midpoint = nextPt
                    ? (selectedBeatPoint.time + nextPt.time) / 2
                    : selectedBeatPoint.time + selectedBeatPoint.intervalSec;
                  void runOverride({
                    beatEdit: {
                      action: "insert",
                      timeSeconds: Number(midpoint.toFixed(4)),
                    },
                  });
                }}
                className="inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] disabled:opacity-40"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-secondary)",
                }}
                title="Insert a beat marker after the selected beat"
              >
                <Plus aria-hidden="true" className="h-3 w-3" />
                <span>Insert</span>
              </button>

              <button
                type="button"
                disabled={isSaving || driftSummary.points.length <= 1}
                data-testid="beat-delete-btn"
                onClick={() => {
                  void runOverride({
                    beatEdit: {
                      action: "delete",
                      beatIndex: clampedBeatIdx,
                    },
                  });
                  setSelectedBeatIdx((i) => Math.max(0, i - 1));
                }}
                className="inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] disabled:opacity-40"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-danger)",
                }}
                title="Remove selected beat marker"
              >
                <Trash2 aria-hidden="true" className="h-3 w-3" />
                <span>Remove</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
