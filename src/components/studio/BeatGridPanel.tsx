"use client";

import { useRef, useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  Check,
  Hand,
  Sparkles,
} from "lucide-react";
import {
  computeTapTempoBpm,
  getDownbeats,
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

  const isRunning =
    activeJob !== null &&
    (activeJob.status === "queued" || activeJob.status === "running");

  const downbeats = tempoMap ? getDownbeats(tempoMap.beats_json) : [];
  const firstDownbeatTime = downbeats[0]?.time ?? 0;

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
    </section>
  );
}
