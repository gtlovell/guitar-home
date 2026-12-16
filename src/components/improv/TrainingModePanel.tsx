"use client";

import React, { type ChangeEvent } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Gauge,
  Lock,
  Mic,
  RotateCcw,
  Sparkles,
  Square,
  TrendingUp,
  Unlock,
  Upload,
  XCircle,
} from "lucide-react";
import {
  VISUAL_FADE_STAGES,
  VISUAL_FADE_STAGE_META,
  buildTrainingSpeedStages,
  computeEffectiveBpm,
  type AutoFadePolicy,
  type GeneratedPhrase,
  type Phrase,
  type TrainingModeState,
  type TrainingRampConfig,
  type TrainingTakeEvaluation,
  type VisualFadeStage,
} from "@/core";

export interface TrainingModePanelProps {
  activePhrase: GeneratedPhrase;
  lockedPhrase: GeneratedPhrase | null;
  trainingState: TrainingModeState;
  latestEvaluation: TrainingTakeEvaluation | null;
  favoritePhrases: readonly Phrase[];
  isRecordingLive: boolean;
  isBusy: boolean;
  lastSavedAttemptId: string | null;
  errorMessage: string | null;
  onLockCurrentPhrase: () => void;
  onUnlockPhrase: () => void;
  onLockFavoritePhrase: (saved: Phrase) => void;
  onUpdateConfig: (patch: Partial<TrainingRampConfig>) => void;
  onSelectFadeStage: (stage: VisualFadeStage) => void;
  onResetSession: () => void;
  onToggleLiveRecord: () => void;
  onUploadWav: (e: ChangeEvent<HTMLInputElement>) => void;
  onSimulateTake: (quality: "clean" | "sloppy") => void;
}

export function TrainingModePanel({
  activePhrase,
  lockedPhrase,
  trainingState,
  latestEvaluation,
  favoritePhrases,
  isRecordingLive,
  isBusy,
  lastSavedAttemptId,
  errorMessage,
  onLockCurrentPhrase,
  onUnlockPhrase,
  onLockFavoritePhrase,
  onUpdateConfig,
  onSelectFadeStage,
  onResetSession,
  onToggleLiveRecord,
  onUploadWav,
  onSimulateTake,
}: TrainingModePanelProps) {
  const effectivePhrase = lockedPhrase ?? activePhrase;
  const isLocked = lockedPhrase !== null;
  const speedStages = buildTrainingSpeedStages(trainingState.config);
  const currentEffectiveBpm = computeEffectiveBpm(
    effectivePhrase.tempoBpm,
    trainingState.currentSpeedPercent / 100,
  );
  const fadeMeta = VISUAL_FADE_STAGE_META[trainingState.visualFadeStage];

  return (
    <section
      data-testid="training-mode-panel"
      className="flex flex-col gap-4 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-primary)",
      }}
    >
      {/* Header & Lock Phrase Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
              Training Mode
            </span>
            <span
              data-testid="training-lock-status"
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold"
              style={{
                backgroundColor: isLocked
                  ? "oklch(0.24 0.065 150)"
                  : "var(--studio-well)",
                border: `1px solid ${
                  isLocked ? "var(--studio-success)" : "var(--studio-border)"
                }`,
                color: isLocked
                  ? "var(--studio-success)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              {isLocked ? (
                <>
                  <Lock aria-hidden="true" className="h-3 w-3" />
                  Locked · Seed #{effectivePhrase.seed}
                </>
              ) : (
                <>
                  <Unlock aria-hidden="true" className="h-3 w-3" />
                  Unlocked (Active Seed #{effectivePhrase.seed})
                </>
              )}
            </span>
            <span
              className="font-mono text-xs"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {effectivePhrase.progressionName} · {effectivePhrase.notes.length} notes
            </span>
          </div>
          <p
            className="m-0 text-xs"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Lock any generated or favorited phrase and internalize it through
            accuracy-gated auto tempo ramps and progressive visual guide fade.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isLocked ? (
            <button
              type="button"
              data-testid="training-unlock-phrase-btn"
              onClick={onUnlockPhrase}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <Unlock aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Unlock Phrase</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="training-lock-phrase-btn"
              onClick={onLockCurrentPhrase}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Lock aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Lock Phrase</span>
            </button>
          )}

          {favoritePhrases.length > 0 ? (
            <select
              aria-label="Lock a favorited phrase"
              data-testid="training-favorite-select"
              defaultValue=""
              onChange={(e) => {
                const match = favoritePhrases.find((p) => p.id === e.target.value);
                if (match) {
                  onLockFavoritePhrase(match);
                  e.target.value = "";
                }
              }}
              className="h-8 rounded-lg px-2 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <option value="">Lock favorite ({favoritePhrases.length})…</option>
              {favoritePhrases.map((fav) => (
                <option key={fav.id} value={fav.id}>
                  ★ {fav.style.replace(/_/g, " ")} · {fav.position.split("·")[0]?.trim()}
                </option>
              ))}
            </select>
          ) : null}

          <button
            type="button"
            data-testid="training-reset-btn"
            onClick={onResetSession}
            className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Reset Ramp</span>
          </button>
        </div>
      </div>

      {/* Auto Tempo Ramp & Visual Fade Config Row */}
      <div
        className="grid gap-3 rounded-lg p-3 sm:grid-cols-3 lg:grid-cols-6"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: "var(--studio-ink-muted)" }}>Start Speed %</span>
          <input
            type="number"
            min={25}
            max={100}
            step={5}
            data-testid="training-start-speed-input"
            value={trainingState.config.startSpeedPercent}
            onChange={(e) =>
              onUpdateConfig({ startSpeedPercent: Number(e.target.value) })
            }
            className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          />
        </label>

        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: "var(--studio-ink-muted)" }}>Step +%</span>
          <input
            type="number"
            min={1}
            max={25}
            step={1}
            data-testid="training-step-speed-input"
            value={trainingState.config.stepSpeedPercent}
            onChange={(e) =>
              onUpdateConfig({ stepSpeedPercent: Number(e.target.value) })
            }
            className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          />
        </label>

        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: "var(--studio-ink-muted)" }}>Target Speed %</span>
          <input
            type="number"
            min={50}
            max={100}
            step={5}
            data-testid="training-target-speed-input"
            value={trainingState.config.targetSpeedPercent}
            onChange={(e) =>
              onUpdateConfig({ targetSpeedPercent: Number(e.target.value) })
            }
            className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          />
        </label>

        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: "var(--studio-ink-muted)" }}>Accuracy Gate %</span>
          <input
            type="number"
            min={65}
            max={98}
            step={1}
            data-testid="training-threshold-input"
            value={trainingState.config.accuracyThreshold}
            onChange={(e) =>
              onUpdateConfig({ accuracyThreshold: Number(e.target.value) })
            }
            className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          />
        </label>

        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: "var(--studio-ink-muted)" }}>Passes / Stage</span>
          <input
            type="number"
            min={1}
            max={5}
            step={1}
            data-testid="training-passes-required-input"
            value={trainingState.config.requiredPassesPerStage}
            onChange={(e) =>
              onUpdateConfig({ requiredPassesPerStage: Number(e.target.value) })
            }
            className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          />
        </label>

        <label className="flex flex-col gap-1 text-[11px]">
          <span style={{ color: "var(--studio-ink-muted)" }}>Visual Auto-Fade</span>
          <select
            data-testid="training-autofade-policy-select"
            value={trainingState.config.autoFadePolicy}
            onChange={(e) =>
              onUpdateConfig({
                autoFadePolicy: e.target.value as AutoFadePolicy,
              })
            }
            className="h-8 rounded-md px-2 text-xs"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <option value="coupled">With Tempo Ramp</option>
            <option value="after_target">After Target Speed</option>
            <option value="manual">Manual Only</option>
          </select>
        </label>
      </div>

      {/* Live Stage Telemetry + Progressive Visual Fade Strip */}
      <div className="grid gap-3 md:grid-cols-3">
        {/* Speed & Consecutive Clean Pass Gate */}
        <div
          className="flex flex-col justify-between gap-2 rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-[11px] font-medium uppercase tracking-wider"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Active Tempo Stage
            </span>
            <span
              data-testid="training-stage-passes"
              className="font-mono text-xs font-semibold tabular-nums"
              style={{ color: "var(--studio-accent)" }}
            >
              {trainingState.consecutiveCleanPasses}/
              {trainingState.config.requiredPassesPerStage} clean
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span
              data-testid="training-current-speed"
              className="font-mono text-2xl font-bold tabular-nums"
              style={{ color: "var(--studio-primary-text)" }}
            >
              {trainingState.currentSpeedPercent}%
            </span>
            <span
              data-testid="training-effective-bpm"
              className="font-mono text-xs tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              ({currentEffectiveBpm} BPM of {effectivePhrase.tempoBpm} BPM)
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {speedStages.map((pct) => {
              const isCurrent = pct === trainingState.currentSpeedPercent;
              const isCompleted = pct < trainingState.currentSpeedPercent;
              return (
                <span
                  key={pct}
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                  style={{
                    backgroundColor: isCurrent
                      ? "var(--studio-primary)"
                      : isCompleted
                        ? "oklch(0.24 0.065 150)"
                        : "var(--studio-surface)",
                    color: isCurrent
                      ? "var(--studio-primary-fg)"
                      : isCompleted
                        ? "var(--studio-success)"
                        : "var(--studio-ink-muted)",
                  }}
                >
                  {pct}%
                </span>
              );
            })}
          </div>
        </div>

        {/* Progressive Visual Guide Fade Stages */}
        <div
          className="flex flex-col justify-between gap-2 rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-[11px] font-medium uppercase tracking-wider"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Progressive Visual Fade
            </span>
            <span
              data-testid="training-fade-stage-badge"
              className="inline-flex items-center gap-1 font-mono text-xs font-semibold"
              style={{
                color:
                  trainingState.visualFadeStage === "hidden"
                    ? "var(--studio-warning)"
                    : trainingState.visualFadeStage === "chords_only"
                      ? "var(--studio-accent)"
                      : "var(--studio-success)",
              }}
            >
              {trainingState.visualFadeStage === "hidden" ? (
                <EyeOff aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Eye aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              {fadeMeta.label}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {VISUAL_FADE_STAGES.map((stage) => {
              const active = trainingState.visualFadeStage === stage;
              return (
                <button
                  key={stage}
                  type="button"
                  data-testid={`training-fade-btn-${stage}`}
                  aria-pressed={active}
                  onClick={() => onSelectFadeStage(stage)}
                  className="rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors"
                  style={{
                    backgroundColor: active
                      ? "var(--studio-accent-soft)"
                      : "var(--studio-surface)",
                    border: `1px solid ${
                      active ? "var(--studio-accent)" : "var(--studio-border)"
                    }`,
                    color: active
                      ? "var(--studio-accent)"
                      : "var(--studio-ink-secondary)",
                  }}
                >
                  {VISUAL_FADE_STAGE_META[stage].shortLabel}
                </button>
              );
            })}
          </div>

          <p
            className="m-0 text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            {fadeMeta.description}
          </p>
        </div>

        {/* Clean Tempo Ceiling & Progress Link */}
        <div
          className="flex flex-col justify-between gap-2 rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-[11px] font-medium uppercase tracking-wider"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Clean Tempo Ceiling
            </span>
            <Link
              href="/progress"
              className="inline-flex items-center gap-1 text-[11px] font-medium underline-offset-2 hover:underline"
              style={{ color: "var(--studio-accent)" }}
            >
              <TrendingUp aria-hidden="true" className="h-3 w-3" />
              <span>Progress</span>
            </Link>
          </div>

          <div className="flex items-baseline gap-2">
            <span
              data-testid="training-clean-ceiling"
              className="font-mono text-2xl font-bold tabular-nums"
              style={{ color: "var(--studio-success)" }}
            >
              {trainingState.highestCleanBpm !== null
                ? `${trainingState.highestCleanBpm} BPM`
                : "—"}
            </span>
            <span
              className="font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              3-pass ceiling:{" "}
              {trainingState.threePassCleanCeilingBpm !== null
                ? `${trainingState.threePassCleanCeilingBpm} BPM`
                : `${trainingState.totalCleanPasses}/3 passes`}
            </span>
          </div>

          <div
            className="flex items-center justify-between font-mono text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            <span>
              Attempts: {trainingState.totalAttempts} ({trainingState.totalCleanPasses} clean)
            </span>
            {lastSavedAttemptId ? (
              <span
                data-testid="training-persisted-badge"
                style={{ color: "var(--studio-success)" }}
              >
                Saved to SQLite
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* Capture & Scoring Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="training-record-toggle-btn"
            disabled={isBusy}
            onClick={onToggleLiveRecord}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-50"
            style={{
              backgroundColor: isRecordingLive
                ? "var(--studio-danger)"
                : "var(--studio-primary)",
              color: "oklch(0.99 0 0)",
            }}
          >
            {isRecordingLive ? (
              <>
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Stop &amp; Score DI Take</span>
              </>
            ) : (
              <>
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Record DI Take ({trainingState.currentSpeedPercent}%)</span>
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
              onChange={onUploadWav}
              disabled={isBusy}
              className="sr-only"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="training-simulate-clean-btn"
            disabled={isBusy || isRecordingLive}
            onClick={() => onSimulateTake("clean")}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "oklch(0.22 0.055 150)",
              border: "1px solid var(--studio-success)",
              color: "var(--studio-success)",
            }}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{isBusy ? "Analyzing…" : "Verify Clean Pass (DI Synth)"}</span>
          </button>
          <button
            type="button"
            data-testid="training-simulate-sloppy-btn"
            disabled={isBusy || isRecordingLive}
            onClick={() => onSimulateTake("sloppy")}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-warning)",
              color: "var(--studio-warning)",
            }}
          >
            <span>Verify Sloppy Take</span>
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

      {/* Latest Take Evaluation Banner */}
      {latestEvaluation ? (
        <div
          data-testid="training-latest-evaluation"
          className="flex flex-col gap-2 rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-well)",
            border: `1px solid ${
              latestEvaluation.takeRecord.passedStage
                ? "var(--studio-success)"
                : "var(--studio-warning)"
            }`,
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold">
              {latestEvaluation.takeRecord.passedStage ? (
                <CheckCircle2
                  aria-hidden="true"
                  className="h-4 w-4"
                  style={{ color: "var(--studio-success)" }}
                />
              ) : (
                <XCircle
                  aria-hidden="true"
                  className="h-4 w-4"
                  style={{ color: "var(--studio-warning)" }}
                />
              )}
              <span data-testid="training-eval-reason">
                {latestEvaluation.takeRecord.summaryReason}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
              <span
                className="rounded px-2 py-0.5 font-semibold"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  color: "var(--studio-ink)",
                }}
              >
                Overall {latestEvaluation.takeRecord.overall}%
              </span>
              {latestEvaluation.takeRecord.pitchAccuracy !== null ? (
                <span
                  className="rounded px-2 py-0.5"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    color: latestEvaluation.takeRecord.passedPitch
                      ? "var(--studio-success)"
                      : "var(--studio-warning)",
                  }}
                >
                  Pitch {latestEvaluation.takeRecord.pitchAccuracy}%
                </span>
              ) : null}
              {latestEvaluation.takeRecord.timingOffsetMs !== null ? (
                <span
                  className="rounded px-2 py-0.5"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    color: latestEvaluation.takeRecord.passedTiming
                      ? "var(--studio-accent)"
                      : "var(--studio-warning)",
                  }}
                >
                  Timing {latestEvaluation.takeRecord.timingOffsetMs >= 0 ? "+" : ""}
                  {latestEvaluation.takeRecord.timingOffsetMs}ms (SD{" "}
                  {latestEvaluation.takeRecord.timingSdMs ?? 0}ms)
                </span>
              ) : null}
            </div>
          </div>

          {trainingState.history.length > 1 ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {trainingState.history.slice(0, 8).map((rec) => (
                <span
                  key={rec.attemptId}
                  className="rounded px-2 py-0.5 font-mono text-[10px] tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: `1px solid ${
                      rec.passedStage
                        ? "var(--studio-success)"
                        : "var(--studio-border)"
                    }`,
                    color: rec.passedStage
                      ? "var(--studio-success)"
                      : "var(--studio-ink-muted)",
                  }}
                >
                  {rec.speedPercent}% · {rec.overall}% ·{" "}
                  {VISUAL_FADE_STAGE_META[rec.visualFadeStage].shortLabel}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
