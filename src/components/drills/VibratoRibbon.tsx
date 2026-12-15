"use client";

import React from "react";
import type { VibratoDrillEvaluation, VibratoDrillPlan } from "@/core";

export interface LiveVibratoSample {
  t: number;
  centsFromTarget: number;
}

export interface VibratoRibbonProps {
  plan: VibratoDrillPlan;
  liveSamples: readonly LiveVibratoSample[];
  evaluation: VibratoDrillEvaluation | null;
}

/**
 * Live pitch-oscillation ribbon & 4-7 Hz rate zone gauge for the Vibrato Control Drill.
 */
export function VibratoRibbon({
  plan,
  liveSamples,
  evaluation,
}: VibratoRibbonProps) {
  const { targetRateMinHz, targetRateMaxHz } = plan.config;
  const maxAbsCents = 90;

  const svgW = 640;
  const svgH = 160;
  const padLeft = 44;
  const padRight = 16;
  const padTop = 14;
  const padBottom = 18;
  const plotW = svgW - padLeft - padRight;
  const plotH = svgH - padTop - padBottom;

  const yForCents = (c: number) => {
    const clamped = Math.max(-maxAbsCents, Math.min(maxAbsCents, c));
    return padTop + plotH / 2 - (clamped / maxAbsCents) * (plotH / 2);
  };

  const centerY = yForCents(0);
  const plus50Y = yForCents(50);
  const minus50Y = yForCents(-50);

  let wavePath = "";
  const evalPoints = evaluation?.ribbonPoints ?? [];
  if (evalPoints.length >= 2) {
    const t0 = evalPoints[0]!.t;
    const tSpan = Math.max(0.3, evalPoints[evalPoints.length - 1]!.t - t0);
    wavePath = evalPoints
      .map((p) => {
        const x = padLeft + ((p.t - t0) / tSpan) * plotW;
        const y = yForCents(p.centsFromTarget);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  } else if (liveSamples.length >= 2) {
    const latestT = liveSamples[liveSamples.length - 1]!.t;
    const windowSec = 2.5;
    const tStart = latestT - windowSec;
    wavePath = liveSamples
      .filter((s) => s.t >= tStart)
      .map((s) => {
        const x = padLeft + ((s.t - tStart) / windowSec) * plotW;
        const y = yForCents(s.centsFromTarget);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }

  // Rate gauge meter position (2..10 Hz scale)
  const rateHz = evaluation?.rateHz ?? null;
  const rateMinScale = 2;
  const rateMaxScale = 10;
  const zoneLeftPct =
    ((targetRateMinHz - rateMinScale) / (rateMaxScale - rateMinScale)) * 100;
  const zoneWidthPct =
    ((targetRateMaxHz - targetRateMinHz) / (rateMaxScale - rateMinScale)) * 100;
  const rateMarkerPct =
    rateHz !== null
      ? Math.max(
          0,
          Math.min(
            100,
            ((rateHz - rateMinScale) / (rateMaxScale - rateMinScale)) * 100,
          ),
        )
      : null;

  return (
    <div
      data-testid="vibrato-oscillation-ribbon"
      className="flex flex-col gap-3 rounded-xl p-3.5"
      style={{
        backgroundColor: "var(--studio-well)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold">
            Pitch-Oscillation Ribbon — {plan.targetNoteName} (S
            {plan.config.string}/F{plan.config.fret})
          </span>
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[10px]"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-accent)",
            }}
          >
            Target Zone {targetRateMinHz}–{targetRateMaxHz} Hz
          </span>
        </div>

        {evaluation && evaluation.rateHz !== null ? (
          <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
            <span
              data-testid="vibrato-rate-badge"
              className="rounded px-2 py-0.5 font-semibold"
              style={{
                backgroundColor: evaluation.inRateZone
                  ? "oklch(0.20 0.05 150)"
                  : "oklch(0.22 0.05 78)",
                border: `1px solid ${
                  evaluation.inRateZone
                    ? "var(--studio-success)"
                    : "var(--studio-warning)"
                }`,
                color: evaluation.inRateZone
                  ? "var(--studio-success)"
                  : "var(--studio-warning)",
              }}
            >
              {evaluation.rateHz.toFixed(2)} Hz{" "}
              {evaluation.inRateZone ? "· In Zone" : "· Outside Zone"}
            </span>
            <span data-testid="vibrato-width-badge">
              {evaluation.widthCents?.toFixed(1)}¢ p-p
            </span>
            <span data-testid="vibrato-evenness-badge">
              Evenness {evaluation.evenness?.toFixed(1)}/100
            </span>
          </div>
        ) : null}
      </div>

      {/* Oscillation Wave SVG */}
      <figure className="m-0 flex flex-col gap-1">
        <svg
          role="img"
          aria-label={`Vibrato pitch oscillation ribbon centered on ${plan.targetNoteName}`}
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="h-40 w-full rounded-lg"
          style={{
            backgroundColor: "var(--studio-bg)",
            border: "1px solid var(--studio-border)",
          }}
        >
          {/* +/- 50 cent comfort envelope */}
          <rect
            x={padLeft}
            y={plus50Y}
            width={plotW}
            height={minus50Y - plus50Y}
            fill="var(--studio-accent)"
            fillOpacity={0.07}
          />
          <line
            x1={padLeft}
            y1={plus50Y}
            x2={svgW - padRight}
            y2={plus50Y}
            stroke="oklch(0.26 0 0)"
            strokeDasharray="3 3"
          />
          <line
            x1={padLeft}
            y1={minus50Y}
            x2={svgW - padRight}
            y2={minus50Y}
            stroke="oklch(0.26 0 0)"
            strokeDasharray="3 3"
          />
          <line
            x1={padLeft}
            y1={centerY}
            x2={svgW - padRight}
            y2={centerY}
            stroke="oklch(0.42 0 0)"
            strokeWidth={1.2}
          />

          <text
            x={padLeft - 6}
            y={plus50Y + 3}
            textAnchor="end"
            fontSize={9}
            fontFamily="var(--font-mono)"
            fill="oklch(0.58 0 0)"
          >
            +50¢
          </text>
          <text
            x={padLeft - 6}
            y={centerY + 3}
            textAnchor="end"
            fontSize={9}
            fontFamily="var(--font-mono)"
            fill="oklch(0.75 0 0)"
          >
            0¢
          </text>
          <text
            x={padLeft - 6}
            y={minus50Y + 3}
            textAnchor="end"
            fontSize={9}
            fontFamily="var(--font-mono)"
            fill="oklch(0.58 0 0)"
          >
            -50¢
          </text>

          {wavePath ? (
            <polyline
              points={wavePath}
              fill="none"
              stroke="var(--studio-accent)"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <text
              x={padLeft + plotW / 2}
              y={centerY - 8}
              textAnchor="middle"
              fontSize={11}
              fontFamily="var(--font-mono)"
              fill="oklch(0.52 0 0)"
            >
              Sustain {plan.targetNoteName} with smooth periodic vibrato (4–7 Hz)
            </text>
          )}
        </svg>
        <figcaption
          className="font-mono text-[10px]"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          Detrended pitch oscillation ribbon (±50¢ shaded band) · Aim for steady
          peaks &amp; troughs
        </figcaption>
      </figure>

      {/* Rate Target Zone Bar (2 Hz -> 10 Hz with highlighted 4-7 Hz singing zone) */}
      <div className="flex flex-col gap-1">
        <div className="flex justify-between font-mono text-[10px]">
          <span style={{ color: "var(--studio-ink-muted)" }}>
            Rate Meter (2 Hz → 10 Hz)
          </span>
          <span style={{ color: "var(--studio-success)" }}>
            Target Singing Zone: {targetRateMinHz}–{targetRateMaxHz} Hz
          </span>
        </div>
        <div
          className="relative h-3.5 w-full overflow-hidden rounded-full"
          style={{
            backgroundColor: "var(--studio-bg)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div
            aria-hidden="true"
            className="absolute top-0 h-full"
            style={{
              left: `${zoneLeftPct}%`,
              width: `${zoneWidthPct}%`,
              backgroundColor: "var(--studio-success)",
              opacity: 0.3,
            }}
          />
          {rateMarkerPct !== null ? (
            <div
              aria-hidden="true"
              className="absolute top-0 h-full w-1.5 -translate-x-1/2 rounded-full"
              style={{
                left: `${rateMarkerPct}%`,
                backgroundColor: evaluation?.inRateZone
                  ? "var(--studio-success)"
                  : "var(--studio-warning)",
              }}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
