"use client";

import React, { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  CheckCircle2,
  Cpu,
  Flame,
  Play,
  Power,
  ShieldCheck,
  SlidersHorizontal,
  Speaker,
  Upload,
} from "lucide-react";
import {
  BUILTIN_CAB_IR_PRESETS,
  BUILTIN_NAM_PRESETS,
  DEFAULT_NAM_RIG_CONFIG,
  resolveNamModelFromConfig,
  summarizeNamModel,
  type NamRigConfig,
} from "@/core";
import {
  getNamRigAudioEngine,
  type NamRigRuntimeStatus,
} from "@/lib/audio/nam-rig-engine";

function getRangeVars(value: number, min: number, max: number): CSSProperties {
  return {
    "--control-value": value,
    "--attr-min": min,
    "--attr-max": max,
  } as CSSProperties;
}

export function NamRigPanel() {
  const [config, setConfig] = useState<NamRigConfig>(DEFAULT_NAM_RIG_CONFIG);
  const [runtime, setRuntime] = useState<NamRigRuntimeStatus>(() =>
    getNamRigAudioEngine().getStatus(),
  );
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const namFileInputRef = useRef<HTMLInputElement | null>(null);
  const cabFileInputRef = useRef<HTMLInputElement | null>(null);
  const actionSeqRef = useRef(0);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());

  const enqueuePersistConfig = useCallback((nextConfig: NamRigConfig) => {
    const task = persistQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        const res = await fetch("/api/nam-rig", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nextConfig),
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || "Failed to save NAM rig settings");
        }
      });
    persistQueueRef.current = task.catch(() => undefined);
    return task;
  }, []);

  // Hydrate persisted NAM rig config without instantiating AudioWorklet unless enabled & active
  useEffect(() => {
    let active = true;
    const engine = getNamRigAudioEngine();
    const unsub = engine.subscribe((nextConfig, nextStatus) => {
      if (!active) return;
      setConfig(nextConfig);
      setRuntime(nextStatus);
    });

    fetch("/api/nam-rig", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(async (data: { config?: NamRigConfig } | null) => {
        if (!active || !data?.config) return;
        setConfig(data.config);
        // Only apply into Web Audio engine if already enabled (strictly lazy-loaded when disabled)
        if (data.config.enabled) {
          await engine.applyConfig(data.config);
        } else {
          setRuntime(engine.getStatus());
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
      unsub();
    };
  }, []);

  const persistAndApply = useCallback(
    async (partial: Partial<NamRigConfig>, feedback?: string) => {
      const seq = ++actionSeqRef.current;
      setErrorMessage(null);
      setSaving(true);
      try {
        const engine = getNamRigAudioEngine();
        const applied = await engine.applyConfig(partial);
        setConfig(applied);
        setRuntime(engine.getStatus());

        await enqueuePersistConfig(engine.getConfig());
        if (feedback && seq === actionSeqRef.current) {
          setStatusMessage(feedback);
        }
      } catch (err) {
        if (seq === actionSeqRef.current) {
          setErrorMessage(
            err instanceof Error ? err.message : "Unable to update NAM rig",
          );
        }
      } finally {
        if (seq === actionSeqRef.current) {
          setSaving(false);
        }
      }
    },
    [enqueuePersistConfig],
  );

  const handleToggleEnabled = () => {
    const nextEnabled = !config.enabled;
    void persistAndApply(
      {
        enabled: nextEnabled,
        bypass: nextEnabled ? false : true,
      },
      nextEnabled
        ? "Enabled optional NAM Amp & Cab IR rig (lazy-loaded). Pitch & onset detection remain strictly on pre-amp dry DI."
        : "Disabled NAM Amp Rig and released AudioWorklet / ConvolverNode (zero CPU overhead).",
    );
  };

  const handleToggleBypass = () => {
    const nextBypass = !config.bypass;
    void persistAndApply(
      { bypass: nextBypass },
      nextBypass
        ? "NAM Rig bypassed for external hardware amp/modeler monitoring."
        : "NAM Amp & Cab IR monitoring engaged.",
    );
  };

  const handleNamFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const seq = ++actionSeqRef.current;
    setErrorMessage(null);
    setSaving(true);
    try {
      const text = await file.text();
      const engine = getNamRigAudioEngine();
      const parsed = await engine.loadCustomNamFile(file.name, text);
      const next = engine.getConfig();
      setConfig(next);
      setRuntime(engine.getStatus());

      await enqueuePersistConfig(next);
      const summary = summarizeNamModel(parsed, file.name);
      if (seq === actionSeqRef.current) {
        setStatusMessage(
          `Loaded NAM capture "${summary.name}" (${summary.architecture}, ${summary.weightCount.toLocaleString()} weights).`,
        );
      }
    } catch (err) {
      if (seq === actionSeqRef.current) {
        setErrorMessage(
          err instanceof Error
            ? `Invalid .nam file: ${err.message}`
            : "Could not parse .nam capture file",
        );
      }
    } finally {
      if (namFileInputRef.current) namFileInputRef.current.value = "";
      if (seq === actionSeqRef.current) {
        setSaving(false);
      }
    }
  };

  const handleCabIrFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const seq = ++actionSeqRef.current;
    setErrorMessage(null);
    setSaving(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const engine = getNamRigAudioEngine();
      const result = await engine.loadCustomCabIrFile(file.name, bytes);
      const next = engine.getConfig();
      setConfig(next);
      setRuntime(engine.getStatus());

      await enqueuePersistConfig(next);
      if (seq === actionSeqRef.current) {
        setStatusMessage(
          `Loaded custom Cabinet IR "${file.name}" (${result.durationMs} ms @ ${result.sampleRate} Hz) into ConvolverNode.`,
        );
      }
    } catch (err) {
      if (seq === actionSeqRef.current) {
        setErrorMessage(
          err instanceof Error
            ? `Invalid WAV Cab IR: ${err.message}`
            : "Could not decode custom Cabinet IR WAV file",
        );
      }
    } finally {
      if (cabFileInputRef.current) cabFileInputRef.current.value = "";
      if (seq === actionSeqRef.current) {
        setSaving(false);
      }
    }
  };

  const handleAuditionRiff = async () => {
    setErrorMessage(null);
    try {
      const engine = getNamRigAudioEngine();
      const { routedThroughNam } = await engine.auditionTestRiff();
      setStatusMessage(
        routedThroughNam
          ? `Auditioned dry-DI test lick through ${activeSummary.name} + ${activeCabLabel}.`
          : "Auditioned dry-DI test lick in bypass mode (no amp/cab coloration).",
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not play audition riff",
      );
    }
  };

  const activeModel = resolveNamModelFromConfig(config);
  const activeSummary = summarizeNamModel(
    activeModel,
    config.customCaptureName ?? "NAM Capture",
  );
  const activeCabPreset = BUILTIN_CAB_IR_PRESETS.find(
    (c) => c.id === config.cabIrId,
  );
  const activeCabLabel =
    config.cabIrId === "custom"
      ? config.customCabName || "Custom WAV Cab IR"
      : activeCabPreset?.name || "4x12 Modern V30";

  const rigEngaged = config.enabled && !config.bypass;

  return (
    <section
      aria-label="Optional Neural Amp Modeler and Cabinet IR Rig"
      data-testid="nam-rig-panel"
      className="flex flex-col gap-4 rounded-xl p-5"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: `1px solid ${
          rigEngaged ? "var(--studio-primary)" : "var(--studio-border)"
        }`,
      }}
    >
      {/* Header + Master Lazy-Load Power & Hardware Bypass */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Flame
              aria-hidden="true"
              className="h-4 w-4 shrink-0"
              style={{
                color: rigEngaged
                  ? "var(--studio-primary-text)"
                  : "var(--studio-ink-muted)",
              }}
            />
            <h2 className="m-0 text-sm font-semibold">
              Optional Neural Amp Modeler (NAM) &amp; Cab IR Rig
            </h2>
            <span
              data-testid="nam-rig-state-badge"
              className="rounded px-2 py-0.5 font-mono text-[11px] font-medium"
              style={{
                backgroundColor: !config.enabled
                  ? "var(--studio-well)"
                  : rigEngaged
                    ? "var(--studio-primary)"
                    : "var(--studio-accent-soft)",
                color: !config.enabled
                  ? "var(--studio-ink-muted)"
                  : rigEngaged
                    ? "var(--studio-primary-fg)"
                    : "var(--studio-accent)",
              }}
            >
              {!config.enabled
                ? "Off · Lazy (0% CPU)"
                : rigEngaged
                  ? "Active · NAM + Cab IR"
                  : "Bypassed (Hardware Amp)"}
            </span>
          </div>
          <p
            className="m-0 mt-1 max-w-[70ch] text-xs leading-relaxed"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Strictly optional, lazy-loaded Web Audio amp &amp; cabinet chain for
            in-app DI monitoring and <code>alphaTab</code> tab synth preview.
            Leave Off or Bypassed when monitoring through a hardware amp or
            modeler.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={handleToggleEnabled}
            aria-pressed={config.enabled}
            data-testid="nam-enable-toggle"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold disabled:opacity-50"
            style={{
              backgroundColor: config.enabled
                ? "var(--studio-primary)"
                : "var(--studio-rail)",
              border: `1px solid ${
                config.enabled
                  ? "var(--studio-primary)"
                  : "var(--studio-border-strong)"
              }`,
              color: config.enabled
                ? "var(--studio-primary-fg)"
                : "var(--studio-ink)",
            }}
          >
            <Power aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{config.enabled ? "NAM Rig: Enabled" : "Enable NAM Rig"}</span>
          </button>

          {config.enabled ? (
            <button
              type="button"
              disabled={saving}
              onClick={handleToggleBypass}
              aria-pressed={config.bypass}
              data-testid="nam-bypass-toggle"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: config.bypass
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-rail)",
                border: `1px solid ${
                  config.bypass
                    ? "var(--studio-accent)"
                    : "var(--studio-border-strong)"
                }`,
                color: config.bypass
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              <span>
                {config.bypass ? "Hardware Bypass: On" : "Bypass Rig"}
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Pre-amp Dry-DI Signal Chain Guarantee Banner */}
      <div
        data-testid="nam-signal-flow-banner"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 text-xs"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <ShieldCheck
            aria-hidden="true"
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--studio-success)" }}
          />
          <span className="font-medium">Pre-Amp Dry Tap Locked:</span>
          <span
            className="font-mono text-[11px]"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Dry DI → [Split] → Pitch &amp; Onset Worklet (Always Clean) │
            Monitor →{" "}
            {rigEngaged
              ? `NAM (${activeSummary.architecture}) → Cab ConvolverNode`
              : "Direct Bypass"}
          </span>
        </div>
        <span
          data-testid="nam-worklet-telemetry"
          className="inline-flex items-center gap-1.5 font-mono text-[11px]"
          style={{
            color: runtime.workletLoaded
              ? "var(--studio-success)"
              : "var(--studio-ink-muted)",
          }}
        >
          <Cpu aria-hidden="true" className="h-3.5 w-3.5" />
          <span>
            {runtime.workletLoaded
              ? `Worklet Loaded · ${runtime.sampleRate} Hz`
              : "Worklet Unloaded · 0% CPU"}
          </span>
        </span>
      </div>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="nam-rig-status"
          className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "var(--studio-accent-soft)",
            border: "1px solid var(--studio-accent)",
            color: "var(--studio-ink)",
          }}
        >
          <CheckCircle2
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: "var(--studio-accent)" }}
          />
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          data-testid="nam-rig-error"
          className="rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "oklch(0.22 0.08 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-ink)",
          }}
        >
          {errorMessage}
        </div>
      ) : null}

      {/* NAM Capture & Cab IR Loaders + Amp Tone Controls */}
      {config.enabled ? (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 lg:grid-cols-2">
            {/* NAM Amp Capture selector + .nam file loader */}
            <div
              className="flex flex-col gap-3 rounded-lg p-3.5"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="nam-capture-select"
                  className="text-xs font-semibold"
                >
                  NAM Amp Capture (.nam)
                </label>
                <button
                  type="button"
                  onClick={() => namFileInputRef.current?.click()}
                  data-testid="nam-upload-btn"
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-ink)",
                  }}
                >
                  <Upload aria-hidden="true" className="h-3 w-3" />
                  <span>Load .nam File</span>
                </button>
                <input
                  ref={namFileInputRef}
                  type="file"
                  accept=".nam,.json,application/json"
                  onChange={(e) => void handleNamFileChange(e)}
                  data-testid="nam-file-input"
                  className="sr-only"
                  aria-label="Upload Neural Amp Modeler .nam file"
                />
              </div>

              <select
                id="nam-capture-select"
                data-testid="nam-capture-select"
                value={config.captureId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  const preset = BUILTIN_NAM_PRESETS.find((p) => p.id === nextId);
                  void persistAndApply(
                    {
                      captureId: nextId,
                      ...(preset ? { cabIrId: preset.recommendedCabId } : {}),
                    },
                    preset
                      ? `Switched NAM capture to ${preset.name}.`
                      : "Switched NAM capture.",
                  );
                }}
                className="h-9 rounded-md px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                {BUILTIN_NAM_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name} ({preset.styleTag})
                  </option>
                ))}
                {config.customCaptureJson ? (
                  <option value="custom">
                    Custom: {config.customCaptureName || activeSummary.name}
                  </option>
                ) : null}
              </select>

              <div
                data-testid="nam-capture-meta"
                className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                <span>Arch: {activeSummary.architecture}</span>
                <span>Weights: {activeSummary.weightCount.toLocaleString()}</span>
                <span>SR: {activeSummary.sampleRate} Hz</span>
                <span>Model: {activeSummary.name}</span>
              </div>
            </div>

            {/* Cabinet IR selector + custom WAV IR upload */}
            <div
              className="flex flex-col gap-3 rounded-lg p-3.5"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="nam-cab-select"
                  className="flex items-center gap-1.5 text-xs font-semibold"
                >
                  <Speaker aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Cabinet Impulse Response (ConvolverNode)</span>
                </label>
                <button
                  type="button"
                  onClick={() => cabFileInputRef.current?.click()}
                  data-testid="cab-ir-upload-btn"
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-ink)",
                  }}
                >
                  <Upload aria-hidden="true" className="h-3 w-3" />
                  <span>Load .wav IR</span>
                </button>
                <input
                  ref={cabFileInputRef}
                  type="file"
                  accept=".wav,audio/wav"
                  onChange={(e) => void handleCabIrFileChange(e)}
                  data-testid="cab-ir-file-input"
                  className="sr-only"
                  aria-label="Upload Cabinet Impulse Response WAV file"
                />
              </div>

              <select
                id="nam-cab-select"
                data-testid="nam-cab-select"
                value={config.cabIrId}
                onChange={(e) => {
                  const nextCab = e.target.value;
                  void persistAndApply(
                    { cabIrId: nextCab },
                    `Loaded Cabinet IR: ${
                      BUILTIN_CAB_IR_PRESETS.find((c) => c.id === nextCab)?.name ??
                      nextCab
                    }.`,
                  );
                }}
                className="h-9 rounded-md px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                {BUILTIN_CAB_IR_PRESETS.map((cab) => (
                  <option key={cab.id} value={cab.id}>
                    {cab.name} — {cab.micSetup}
                  </option>
                ))}
                {config.cabIrId === "custom" ? (
                  <option value="custom">
                    Custom WAV IR: {config.customCabName || "Uploaded IR"}
                  </option>
                ) : null}
              </select>

              <p
                className="m-0 text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                {activeCabPreset?.description ??
                  `Active custom impulse response: ${activeCabLabel}.`}
              </p>
            </div>
          </div>

          {/* 5-Knob Amp Tone Stack & Gain Staging */}
          <div
            className="grid gap-3 rounded-lg p-3.5 sm:grid-cols-2 lg:grid-cols-5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            {(
              [
                {
                  key: "inputGainDb",
                  label: "Input Gain",
                  min: -12,
                  max: 18,
                  step: 0.5,
                  format: (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)} dB`,
                },
                {
                  key: "bass",
                  label: "Bass",
                  min: 0,
                  max: 10,
                  step: 0.5,
                  format: (v: number) => v.toFixed(1),
                },
                {
                  key: "mid",
                  label: "Mid",
                  min: 0,
                  max: 10,
                  step: 0.5,
                  format: (v: number) => v.toFixed(1),
                },
                {
                  key: "treble",
                  label: "Treble",
                  min: 0,
                  max: 10,
                  step: 0.5,
                  format: (v: number) => v.toFixed(1),
                },
                {
                  key: "outputGainDb",
                  label: "Output",
                  min: -24,
                  max: 12,
                  step: 0.5,
                  format: (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)} dB`,
                },
              ] as const
            ).map((knob) => {
              const val = config[knob.key];
              return (
                <div key={knob.key} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <label
                      htmlFor={`nam-knob-${knob.key}`}
                      style={{ color: "var(--studio-ink-secondary)" }}
                    >
                      {knob.label}
                    </label>
                    <span className="font-mono tabular-nums">
                      {knob.format(val)}
                    </span>
                  </div>
                  <input
                    id={`nam-knob-${knob.key}`}
                    data-testid={`nam-knob-${knob.key}`}
                    type="range"
                    min={knob.min}
                    max={knob.max}
                    step={knob.step}
                    value={val}
                    onChange={(e) => {
                      const nextVal = Number(e.target.value);
                      setConfig((prev) => ({ ...prev, [knob.key]: nextVal }));
                      void getNamRigAudioEngine().applyConfig({
                        [knob.key]: nextVal,
                      });
                    }}
                    onMouseUp={(e) =>
                      void persistAndApply({
                        [knob.key]: Number((e.target as HTMLInputElement).value),
                      })
                    }
                    onTouchEnd={(e) =>
                      void persistAndApply({
                        [knob.key]: Number((e.target as HTMLInputElement).value),
                      })
                    }
                    className="studio-range"
                    style={getRangeVars(val, knob.min, knob.max)}
                  />
                </div>
              );
            })}
          </div>

          {/* alphaTab Preview Routing + Audition Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                data-testid="nam-route-tabsynth-toggle"
                checked={config.routeTabSynth}
                onChange={(e) =>
                  void persistAndApply(
                    { routeTabSynth: e.target.checked },
                    e.target.checked
                      ? "alphaTab preview playback will now route through the active NAM Amp & Cab IR rig."
                      : "alphaTab preview playback restored to clean synth output.",
                  )
                }
                className="h-4 w-4 rounded"
              />
              <span className="flex items-center gap-1.5">
                <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
                <span>
                  Route <code>alphaTab</code> Tab Synth preview through NAM +
                  Cab IR
                </span>
              </span>
            </label>

            <button
              type="button"
              onClick={() => void handleAuditionRiff()}
              data-testid="nam-audition-btn"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-surface-hover)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <Play aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Audition DI Riff through Rig</span>
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
