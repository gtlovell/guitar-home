"use client";

import type { CSSProperties } from "react";
import {
  Disc3,
  Drum,
  Guitar,
  Headphones,
  Layers,
  Mic2,
  Music,
  Piano,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  STEM_KINDS,
  type Stem,
  type StemKind,
  type StemMixStateMap,
  type StemSeparationModel,
} from "@/core";
import type { ProcessingJobSnapshot } from "@/lib/processing/processing-service";

export interface StemMixerPanelProps {
  stems: readonly Stem[];
  mixState: StemMixStateMap;
  useStemPlayback: boolean;
  selectedModel: StemSeparationModel;
  activeJob: ProcessingJobSnapshot | null;
  isDecodingStems: boolean;
  mlWorkerStatus: "checking" | "connected" | "offline";
  onSelectModel: (model: StemSeparationModel) => void;
  onStartSeparation: () => void;
  onDeleteStems: () => void;
  onToggleUseStemPlayback: (useStems: boolean) => void;
  onChangeStemGain: (kind: StemKind, gain: number) => void;
  onToggleStemMute: (kind: StemKind) => void;
  onToggleStemSolo: (kind: StemKind) => void;
  onPresetMuteGuitar: () => void;
  onPresetSoloGuitar: () => void;
  onPresetResetMix: () => void;
}

const STEM_META: Record<
  StemKind,
  { label: string; accent: string; icon: typeof Guitar }
> = {
  guitar: { label: "Guitar", accent: "var(--studio-primary-text)", icon: Guitar },
  bass: { label: "Bass", accent: "var(--studio-accent)", icon: Disc3 },
  drums: { label: "Drums", accent: "var(--studio-warning)", icon: Drum },
  vocals: { label: "Vocals", accent: "var(--studio-success)", icon: Mic2 },
  piano: { label: "Piano", accent: "#a78bfa", icon: Piano },
  other: { label: "Other", accent: "var(--studio-ink-secondary)", icon: Music },
};

function getRangeVars(value: number, min: number, max: number): CSSProperties {
  return {
    "--control-value": value,
    "--attr-min": min,
    "--attr-max": max,
  } as CSSProperties;
}

export function StemMixerPanel({
  stems,
  mixState,
  useStemPlayback,
  selectedModel,
  activeJob,
  isDecodingStems,
  mlWorkerStatus,
  onSelectModel,
  onStartSeparation,
  onDeleteStems,
  onToggleUseStemPlayback,
  onChangeStemGain,
  onToggleStemMute,
  onToggleStemSolo,
  onPresetMuteGuitar,
  onPresetSoloGuitar,
  onPresetResetMix,
}: StemMixerPanelProps) {
  const hasStems = stems.length > 0;
  const isRunning =
    activeJob !== null &&
    (activeJob.status === "queued" || activeJob.status === "running");
  const anySolo = STEM_KINDS.some((k) => mixState[k].solo);

  return (
    <section
      aria-label="6-stem separation and mixer"
      data-testid="stem-mixer-panel"
      className="flex flex-col gap-4 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Header + Model selector + Separate action */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span
            className="flex h-8 w-8 items-center justify-center rounded-lg"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-primary-text)",
            }}
          >
            <Layers aria-hidden="true" className="h-4 w-4" />
          </span>
          <div>
            <h2 className="m-0 text-sm font-semibold">
              6-Stem Separation &amp; Sample-Aligned Mixer
            </h2>
            <p
              className="m-0 text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {hasStems
                ? `${stems.length} aligned stems · Model: ${stems[0]?.model ?? selectedModel}`
                : mlWorkerStatus === "connected"
                  ? "Local ML worker ready (HT-Demucs / BS-RoFormer)"
                  : "Worker offline — local zero-phase DSP 6-stem fallback available"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="stem-model-select">
            Stem separation model
          </label>
          <select
            id="stem-model-select"
            data-testid="stem-model-select"
            value={selectedModel}
            disabled={isRunning}
            onChange={(e) =>
              onSelectModel(e.target.value as StemSeparationModel)
            }
            className="h-8 rounded-md px-2 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <option value="htdemucs_6s">HT-Demucs (htdemucs_6s)</option>
            <option value="bs-roformer">BS-RoFormer</option>
          </select>

          <button
            type="button"
            onClick={onStartSeparation}
            disabled={isRunning || isDecodingStems}
            data-testid="separate-stems-btn"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              {isRunning
                ? `Separating (${activeJob?.progress ?? 0}%)`
                : hasStems
                  ? "Re-Separate Stems"
                  : "Separate 6 Stems"}
            </span>
          </button>

          {hasStems ? (
            <>
              <button
                type="button"
                onClick={() => onToggleUseStemPlayback(!useStemPlayback)}
                aria-pressed={useStemPlayback}
                data-testid="toggle-stem-playback-mode"
                className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
                style={{
                  backgroundColor: useStemPlayback
                    ? "var(--studio-accent-soft)"
                    : "var(--studio-rail)",
                  border: `1px solid ${
                    useStemPlayback
                      ? "var(--studio-accent)"
                      : "var(--studio-border)"
                  }`,
                  color: useStemPlayback
                    ? "var(--studio-accent)"
                    : "var(--studio-ink-secondary)",
                }}
              >
                <Headphones aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{useStemPlayback ? "6-Stem Active" : "Original Mix"}</span>
              </button>

              <button
                type="button"
                onClick={onDeleteStems}
                disabled={isRunning}
                aria-label="Clear separated stems"
                data-testid="clear-stems-btn"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md disabled:opacity-45"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-muted)",
                }}
              >
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </>
          ) : null}
        </div>
      </div>

      {/* Live job progress bar */}
      {isRunning || isDecodingStems ? (
        <div
          data-testid="stem-job-progress"
          className="flex flex-col gap-1.5 rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span style={{ color: "var(--studio-ink)" }}>
              {isDecodingStems
                ? "Decoding sample-aligned stems into Web Audio engine..."
                : activeJob?.stage || "Processing stems..."}
            </span>
            <span
              className="font-mono tabular-nums"
              style={{ color: "var(--studio-accent)" }}
            >
              {isDecodingStems ? "99%" : `${activeJob?.progress ?? 0}%`}
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: "var(--studio-surface-hover)" }}
          >
            <div
              className="h-full rounded-full transition-all duration-200"
              style={{
                width: `${isDecodingStems ? 99 : Math.max(4, activeJob?.progress ?? 0)}%`,
                backgroundColor: "var(--studio-primary)",
              }}
            />
          </div>
        </div>
      ) : null}

      {/* Mixer console strips */}
      {hasStems ? (
        <div className="flex flex-col gap-3">
          {/* Quick practice presets */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onPresetMuteGuitar}
                data-testid="stem-preset-mute-guitar"
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
                style={{
                  backgroundColor:
                    mixState.guitar.muted && !anySolo
                      ? "var(--studio-primary)"
                      : "var(--studio-rail)",
                  border: `1px solid ${
                    mixState.guitar.muted && !anySolo
                      ? "var(--studio-primary)"
                      : "var(--studio-border-strong)"
                  }`,
                  color:
                    mixState.guitar.muted && !anySolo
                      ? "var(--studio-primary-fg)"
                      : "var(--studio-ink)",
                }}
              >
                <Guitar aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Mute Guitar (Play Along)</span>
              </button>

              <button
                type="button"
                onClick={onPresetSoloGuitar}
                data-testid="stem-preset-solo-guitar"
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
                style={{
                  backgroundColor: mixState.guitar.solo
                    ? "var(--studio-accent-soft)"
                    : "var(--studio-rail)",
                  border: `1px solid ${
                    mixState.guitar.solo
                      ? "var(--studio-accent)"
                      : "var(--studio-border)"
                  }`,
                  color: mixState.guitar.solo
                    ? "var(--studio-accent)"
                    : "var(--studio-ink-secondary)",
                }}
              >
                <span>Solo Guitar</span>
              </button>

              <button
                type="button"
                onClick={onPresetResetMix}
                data-testid="stem-preset-reset"
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-secondary)",
                }}
              >
                <RotateCcw aria-hidden="true" className="h-3 w-3" />
                <span>Reset</span>
              </button>
            </div>

            <span
              className="font-mono text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Sample-locked across 25%–100% speed &amp; A/B loops
            </span>
          </div>

          {/* 6-channel mixer grid */}
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {STEM_KINDS.map((kind) => {
              const meta = STEM_META[kind];
              const Icon = meta.icon;
              const ch = mixState[kind];
              const pct = Math.round(ch.gain * 100);
              const effectivelySilent = ch.muted || (anySolo && !ch.solo);

              return (
                <div
                  key={kind}
                  data-testid={`stem-channel-${kind}`}
                  className="flex flex-col gap-2 rounded-lg p-3 transition-opacity duration-150"
                  style={{
                    backgroundColor: "var(--studio-rail)",
                    border: `1px solid ${
                      ch.solo
                        ? "var(--studio-accent)"
                        : ch.muted
                          ? "var(--studio-border)"
                          : "var(--studio-border-strong)"
                    }`,
                    opacity: effectivelySilent ? 0.62 : 1,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Icon
                        aria-hidden="true"
                        className="h-3.5 w-3.5"
                        style={{ color: meta.accent }}
                      />
                      <span className="text-xs font-semibold">{meta.label}</span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onToggleStemMute(kind)}
                        aria-label={`Mute ${meta.label} stem`}
                        aria-pressed={ch.muted}
                        data-testid={`stem-mute-${kind}`}
                        className="flex h-6 w-7 items-center justify-center rounded font-mono text-[11px] font-semibold"
                        style={{
                          backgroundColor: ch.muted
                            ? "var(--studio-danger)"
                            : "var(--studio-well)",
                          border: `1px solid ${
                            ch.muted
                              ? "var(--studio-danger)"
                              : "var(--studio-border)"
                          }`,
                          color: ch.muted
                            ? "#ffffff"
                            : "var(--studio-ink-secondary)",
                        }}
                      >
                        M
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleStemSolo(kind)}
                        aria-label={`Solo ${meta.label} stem`}
                        aria-pressed={ch.solo}
                        data-testid={`stem-solo-${kind}`}
                        className="flex h-6 w-7 items-center justify-center rounded font-mono text-[11px] font-semibold"
                        style={{
                          backgroundColor: ch.solo
                            ? "var(--studio-accent)"
                            : "var(--studio-well)",
                          border: `1px solid ${
                            ch.solo
                              ? "var(--studio-accent)"
                              : "var(--studio-border)"
                          }`,
                          color: ch.solo
                            ? "var(--studio-bg)"
                            : "var(--studio-ink-secondary)",
                        }}
                      >
                        S
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <label htmlFor={`stem-fader-${kind}`} className="sr-only">
                      {meta.label} stem volume
                    </label>
                    <input
                      id={`stem-fader-${kind}`}
                      type="range"
                      data-testid={`stem-fader-${kind}`}
                      min={0}
                      max={150}
                      step={1}
                      value={pct}
                      aria-valuetext={`${meta.label} ${pct}%`}
                      onChange={(e) =>
                        onChangeStemGain(kind, Number(e.target.value) / 100)
                      }
                      className="studio-range"
                      style={{
                        ...getRangeVars(pct, 0, 150),
                        "--slider-fill-color": meta.accent,
                      } as CSSProperties}
                    />
                    <span className="w-10 shrink-0 text-right font-mono text-[11px] tabular-nums">
                      {pct}%
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <p
          className="m-0 rounded-lg px-3 py-2.5 text-xs"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink-secondary)",
          }}
        >
          Split this track into sample-aligned <strong>guitar, bass, drums, vocals, piano,</strong> and{" "}
          <strong>other</strong> stems so you can mute the original guitar and play along with zero
          phase drift at 25%–100% speed.
        </p>
      )}
    </section>
  );
}
