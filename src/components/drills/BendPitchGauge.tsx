"use client";

import React from "react";
import type { BendDrillEvaluation, BendDrillPlan } from "@/core";

export interface LivePitchTraceSample {
  t: number;
  centsFromStart: number;
}

export interface BendPitchGaugeProps {
  plan: BendDrillPlan;
  toleranceCents: number;
  liveSamples: readonly LivePitchTraceSample[];
  liveCentsFromStart: number | null;
  evaluation: BendDrillEvaluation | null;
}

/**
 * Live pitch-trace gauge & post-take bend contour plot for the Bend Intonation Drill.
 * Clearly highlights the ±tolerance target lock zone and distinguishes excluded bend
 * travel frames from target-hold plateau frames.
 */
export function BendPitchGauge({
  plan,
  toleranceCents,
  liveSamples,
  liveCentsFromStart,
  evaluation,
}: BendPitchGaugeProps) {
  const targetCents = plan.config.targetSemitones * 100;
  const minCents = -40;
  const maxCents = targetCents + 65;
  const span = maxCents - minCents;

  const svgW = 640;
  const svgH = 176;
  const padLeft = 46;
  const padRight = 16;
  const padTop = 14;
  const padBottom = 22;
  const plotW = svgW - padLeft - padRight;
  const plotH = svgH - padTop - padBottom;

  const yForCents = (c: number) => {
    const clamped = Math.max(minCents, Math.min(maxCents, c));
    return padTop + plotH - ((clamped - minCents) / span) * plotH;
  };

  const targetY = yForCents(targetCents);
  const baseY = yForCents(0);
  const zoneTopY = yForCents(targetCents + toleranceCents);
  const zoneBottomY = yForCents(targetCents - toleranceCents);

  // Build polyline segments for either post-take contour (split into travel vs plateau) or live rolling trace
  const hasEvalContour = Boolean(evaluation && evaluation.contourPoints.length >= 2);
  const travelSegments: string[] = [];
  const plateauSegments: string[] = [];
  let livePolyline = "";

  if (hasEvalContour && evaluation) {
    const pts = evaluation.contourPoints;
    const t0 = pts[0]!.t;
    const tSpan = Math.max(0.25, pts[pts.length - 1]!.t - t0);
    const xForT = (t: number) => padLeft + ((t - t0) / tSpan) * plotW;

    let curTravel: string[] = [];
    let curPlateau: string[] = [];
    const flushTravel = () => {
      if (curTravel.length >= 2) travelSegments.push(curTravel.join(" "));
      curTravel = [];
    };
    const flushPlateau = () => {
      if (curPlateau.length >= 2) plateauSegments.push(curPlateau.join(" "));
      curPlateau = [];
    };

    for (const pt of pts) {
      const coord = `${xForT(pt.t).toFixed(1)},${yForCents(pt.centsFromStart).toFixed(1)}`;
      if (pt.inPlateau) {
        flushTravel();
        curPlateau.push(coord);
      } else {
        flushPlateau();
        curTravel.push(coord);
      }
    }
    flushTravel();
    flushPlateau();
  } else if (liveSamples.length >= 2) {
    const latestT = liveSamples[liveSamples.length - 1]!.t;
    const windowSec = 3.0;
    const tStart = latestT - windowSec;
    livePolyline = liveSamples
      .filter((s) => s.t >= tStart)
      .map((s) => {
        const x = padLeft + ((s.t - tStart) / windowSec) * plotW;
        const y = yForCents(s.centsFromStart);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }

  const liveErrorCents =
    liveCentsFromStart !== null ? liveCentsFromStart - targetCents : null;
  const isLiveLocked =
    liveErrorCents !== null && Math.abs(liveErrorCents) <= toleranceCents;

  return (
    <div
      data-testid="bend-pitch-gauge"
      className="flex flex-col gap-2 rounded-xl p-3.5"
      style={{
        backgroundColor: "var(--studio-well)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold">
            Pitch-Trace Lock Gauge: {plan.startNoteName} → {plan.targetNoteName}
          </span>
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[10px]"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-accent)",
            }}
          >
            Target +{targetCents}¢ (±{toleranceCents}¢)
          </span>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
          {liveCentsFromStart !== null ? (
            <span
              data-testid="bend-live-lock-readout"
              className="rounded px-2 py-0.5 font-semibold"
              style={{
                backgroundColor: isLiveLocked
                  ? "oklch(0.20 0.05 150)"
                  : "var(--studio-rail)",
                border: `1px solid ${
                  isLiveLocked ? "var(--studio-success)" : "var(--studio-border)"
                }`,
                color: isLiveLocked
                  ? "var(--studio-success)"
                  : "var(--studio-ink)",
              }}
            >
              LIVE {liveCentsFromStart >= 0 ? "+" : ""}
              {liveCentsFromStart.toFixed(0)}¢{" "}
              {isLiveLocked ? "· LOCKED" : ""}
            </span>
          ) : evaluation && evaluation.peakCentsError !== null ? (
            <span
              data-testid="bend-peak-error-badge"
              className="rounded px-2 py-0.5 font-semibold"
              style={{
                backgroundColor: evaluation.withinTargetCents
                  ? "oklch(0.20 0.05 150)"
                  : "oklch(0.22 0.05 78)",
                border: `1px solid ${
                  evaluation.withinTargetCents
                    ? "var(--studio-success)"
                    : "var(--studio-warning)"
                }`,
                color: evaluation.withinTargetCents
                  ? "var(--studio-success)"
                  : "var(--studio-warning)",
              }}
            >
              Peak {evaluation.peakCentsError >= 0 ? "+" : ""}
              {evaluation.peakCentsError.toFixed(1)}¢
            </span>
          ) : (
            <span style={{ color: "var(--studio-ink-muted)" }}>
              Play dry DI or run a fixture take
            </span>
          )}
        </div>
      </div>

      <figure className="m-0 flex flex-col gap-1">
        <svg
          role="img"
          aria-label={`Bend pitch trace from ${plan.startNoteName} to ${plan.targetNoteName} with target lock band at plus ${targetCents} cents plus or minus ${toleranceCents} cents`}
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="h-44 w-full rounded-lg"
          style={{
            backgroundColor: "var(--studio-bg)",
            border: "1px solid var(--studio-border)",
          }}
        >
          {/* Target ±tolerance lock band */}
          <rect
            x={padLeft}
            y={zoneTopY}
            width={plotW}
            height={Math.max(4, zoneBottomY - zoneTopY)}
            fill="var(--studio-success)"
            fillOpacity={0.18}
          />
          <line
            x1={padLeft}
            y1={targetY}
            x2={svgW - padRight}
            y2={targetY}
            stroke="var(--studio-success)"
            strokeWidth={1.4}
            strokeDasharray="5 3"
          />
          <text
            x={padLeft - 6}
            y={targetY + 3.5}
            textAnchor="end"
            fontSize={9.5}
            fontFamily="var(--font-mono)"
            fill="var(--studio-success)"
          >
            +{targetCents}¢
          </text>

          {/* Intermediate semitone gridlines */}
          {Array.from({ length: plan.config.targetSemitones }, (_, idx) => {
            const c = idx * 100;
            const y = yForCents(c);
            return (
              <g key={c}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={svgW - padRight}
                  y2={y}
                  stroke={c === 0 ? "oklch(0.36 0 0)" : "oklch(0.22 0 0)"}
                  strokeWidth={c === 0 ? 1.2 : 1}
                />
                <text
                  x={padLeft - 6}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize={9}
                  fontFamily="var(--font-mono)"
                  fill="oklch(0.62 0 0)"
                >
                  {c === 0 ? "0¢" : `+${c}¢`}
                </text>
              </g>
            );
          })}

          {/* Baseline reference label */}
          <text
            x={padLeft + 6}
            y={baseY - 4}
            fontSize={9}
            fontFamily="var(--font-mono)"
            fill="oklch(0.58 0 0)"
          >
            Start: {plan.startNoteName} (S{plan.config.string}/F{plan.config.fret})
          </text>
          <text
            x={padLeft + 6}
            y={zoneTopY - 3}
            fontSize={9}
            fontFamily="var(--font-mono)"
            fill="var(--studio-success)"
          >
            Target Hold: {plan.targetNoteName} (±{toleranceCents}¢)
          </text>

          {/* Travel frames (excluded from hold accuracy) */}
          {travelSegments.map((pts, idx) => (
            <polyline
              key={`travel-${idx}`}
              points={pts}
              fill="none"
              stroke="var(--studio-primary-text)"
              strokeWidth={2}
              strokeDasharray="4 3"
              opacity={0.7}
            />
          ))}

          {/* Target-hold plateau frames (measured for cents accuracy) */}
          {plateauSegments.map((pts, idx) => (
            <polyline
              key={`plateau-${idx}`}
              points={pts}
              fill="none"
              stroke="var(--studio-accent)"
              strokeWidth={3}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

          {/* Live streaming dry-DI trace */}
          {!hasEvalContour && livePolyline ? (
            <polyline
              points={livePolyline}
              fill="none"
              stroke={
                isLiveLocked ? "var(--studio-success)" : "var(--studio-accent)"
              }
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}

          {/* Live pointer dot at right edge */}
          {liveCentsFromStart !== null ? (
            <circle
              cx={svgW - padRight - 6}
              cy={yForCents(liveCentsFromStart)}
              r={5}
              fill={
                isLiveLocked ? "var(--studio-success)" : "var(--studio-primary)"
              }
              stroke="var(--studio-ink)"
              strokeWidth={1.4}
            />
          ) : null}
        </svg>
        <figcaption
          className="flex flex-wrap justify-between gap-2 font-mono text-[10px]"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          <span>
            Green band = ±{toleranceCents}¢ target lock · Teal solid = scored
            plateau · Amber dashed = travel frames (excluded)
          </span>
          {evaluation ? (
            <span data-testid="bend-travel-excluded-count">
              {evaluation.travelFramesExcluded} travel frames excluded ·{" "}
              {evaluation.plateauFramesCount} hold frames scored
            </span>
          ) : null}
        </figcaption>
      </figure>
    </div>
  );
}
