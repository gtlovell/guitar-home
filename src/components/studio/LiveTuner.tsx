"use client";

import { useEffect, useState } from "react";
import { Radio, Zap } from "lucide-react";
import { getDryDiInputManager } from "@/lib/audio/di-input";
import { useTransportStore } from "@/lib/transport/transport-store";

const STANDARD_STRINGS = [
  { label: "E2", midi: 40 },
  { label: "A2", midi: 45 },
  { label: "D3", midi: 50 },
  { label: "G3", midi: 55 },
  { label: "B3", midi: 59 },
  { label: "E4", midi: 64 },
] as const;

export function LiveTuner({ compact = false }: { compact?: boolean }) {
  const noteName = useTransportStore((s) => s.livePitchNoteName);
  const frequencyHz = useTransportStore((s) => s.livePitchHz);
  const centsDeviation = useTransportStore((s) => s.liveCentsDeviation);
  const confidence = useTransportStore((s) => s.livePitchConfidence);
  const gated = useTransportStore((s) => s.liveGated);
  const onsetCount = useTransportStore((s) => s.liveOnsetCount);
  const lastOnsetPulseAt = useTransportStore((s) => s.lastOnsetPulseAt);
  const noiseGateDb = useTransportStore((s) => s.noiseGateDb);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);

  const [onsetFlash, setOnsetFlash] = useState(false);

  useEffect(() => {
    if (lastOnsetPulseAt === 0) return;
    setOnsetFlash(true);
    const timer = window.setTimeout(() => setOnsetFlash(false), 260);
    return () => window.clearTimeout(timer);
  }, [lastOnsetPulseAt]);

  const clampedCents =
    centsDeviation !== null ? Math.max(-50, Math.min(50, centsDeviation)) : 0;
  const indicatorPct = ((clampedCents + 50) / 100) * 100;
  const absCents = centsDeviation !== null ? Math.abs(centsDeviation) : null;

  const tuneColor =
    absCents === null
      ? "var(--studio-ink-muted)"
      : absCents <= 5
        ? "var(--studio-success)"
        : absCents <= 15
          ? "var(--studio-warning)"
          : "var(--studio-danger)";

  const inputLatencyMs = activeDeviceProfile?.inputLatencyMs ?? 0;

  const handleTestString = (midi: number) => {
    getDryDiInputManager().runSignalHealthTestNote(midi);
  };

  return (
    <section
      data-testid="live-tuner-panel"
      className={`flex flex-col gap-3.5 rounded-xl ${compact ? "p-4" : "p-5"}`}
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Radio
            aria-hidden="true"
            className="h-4 w-4"
            style={{ color: "var(--studio-accent)" }}
          />
          <h2 className="m-0 text-sm font-semibold">
            Live DI Tuner &amp; Pick-Attack Detector
          </h2>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span
            data-testid="tuner-latency-comp"
            className="rounded px-2 py-0.5 tabular-nums"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            Comp -{inputLatencyMs.toFixed(1)} ms
          </span>
          <span
            data-testid="pick-attack-indicator"
            data-onset-active={onsetFlash ? "true" : "false"}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition-colors duration-100"
            style={{
              backgroundColor: onsetFlash
                ? "var(--studio-primary)"
                : "var(--studio-well)",
              border: `1px solid ${
                onsetFlash
                  ? "var(--studio-primary-text)"
                  : "var(--studio-border)"
              }`,
              color: onsetFlash
                ? "var(--studio-primary-fg)"
                : "var(--studio-ink-muted)",
            }}
          >
            <Zap aria-hidden="true" className="h-3 w-3" />
            <span>PICK</span>
            <span className="tabular-nums" data-testid="pick-attack-count">
              {onsetCount}
            </span>
          </span>
        </div>
      </div>

      {/* Main chromatic pitch readout + cents meter */}
      <div
        className="flex flex-col gap-3 rounded-lg p-3.5"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex items-baseline justify-between gap-3">
          <div className="flex items-baseline gap-2.5">
            <span
              data-testid="tuner-note-name"
              className="min-w-[3.25rem] font-mono text-3xl font-semibold tracking-tight tabular-nums"
              style={{ color: noteName ? tuneColor : "var(--studio-ink-muted)" }}
            >
              {noteName ?? "--"}
            </span>
            <span
              data-testid="tuner-frequency"
              className="font-mono text-xs tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {frequencyHz !== null ? `${frequencyHz.toFixed(1)} Hz` : "Awaiting DI signal"}
            </span>
          </div>

          <div className="flex items-center gap-3 font-mono text-xs tabular-nums">
            <span
              data-testid="tuner-cents"
              style={{ color: tuneColor }}
            >
              {centsDeviation !== null
                ? `${centsDeviation >= 0 ? "+" : ""}${centsDeviation.toFixed(1)}¢`
                : "0.0¢"}
            </span>
            <span
              data-testid="tuner-confidence"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {gated
                ? `Gated (< ${noiseGateDb} dB)`
                : `Conf ${Math.round(confidence * 100)}%`}
            </span>
          </div>
        </div>

        {/* Cents deviation gauge (-50c to +50c) with +/-5c green target zone */}
        <div className="flex flex-col gap-1">
          <div
            role="meter"
            aria-label="Pitch cents deviation"
            aria-valuemin={-50}
            aria-valuemax={50}
            aria-valuenow={
              centsDeviation !== null ? Number(centsDeviation.toFixed(1)) : 0
            }
            aria-valuetext={
              noteName && centsDeviation !== null
                ? `${noteName} ${centsDeviation >= 0 ? "sharp" : "flat"} by ${Math.abs(centsDeviation).toFixed(1)} cents`
                : "No pitched note detected"
            }
            className="relative h-4 overflow-hidden rounded-full"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            {/* +/- 5 cent in-tune tolerance zone (10% of 100c span centered at 50%) */}
            <div
              aria-hidden="true"
              className="absolute inset-y-0"
              style={{
                left: "45%",
                width: "10%",
                backgroundColor: "oklch(0.32 0.08 150 / 0.55)",
              }}
            />
            {/* Center 0-cent tick */}
            <div
              aria-hidden="true"
              className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2"
              style={{ backgroundColor: "var(--studio-border-strong)" }}
            />
            {/* Active pitch needle */}
            {noteName !== null ? (
              <div
                aria-hidden="true"
                className="absolute top-0.5 bottom-0.5 w-2 -translate-x-1/2 rounded-full transition-[left] duration-75"
                style={{
                  left: `${indicatorPct}%`,
                  backgroundColor: tuneColor,
                }}
              />
            ) : null}
          </div>

          <div
            className="flex justify-between font-mono text-[10px] tabular-nums"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            <span>-50¢ Flat</span>
            <span>±5¢ In Tune</span>
            <span>+50¢ Sharp</span>
          </div>
        </div>
      </div>

      {/* Signal-health test triggers using the exact same shared DSP detector */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="text-xs"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          Verify MPM pitch &amp; pick-attack kernel (E2–E4):
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {STANDARD_STRINGS.map((str) => (
            <button
              key={str.label}
              type="button"
              onClick={() => handleTestString(str.midi)}
              data-testid={`tuner-test-${str.label}`}
              className="inline-flex min-h-7 min-w-8 items-center justify-center rounded-md px-2 font-mono text-[11px] font-medium transition-colors duration-150"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              {str.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
