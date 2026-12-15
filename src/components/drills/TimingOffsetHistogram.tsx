"use client";

import React from "react";
import type { TimingDrillEvaluation } from "@/core";

export interface TimingOffsetHistogramProps {
  evaluation: TimingDrillEvaluation;
  toleranceMs: number;
}

/**
 * Early/Late ms onset offset histogram for the Funk Timing & Groove Drill (LOV-270).
 * Explicitly separates Signed Mean Bias (rushing vs in-pocket vs dragging) from Consistency SD.
 */
export function TimingOffsetHistogram({
  evaluation,
  toleranceMs,
}: TimingOffsetHistogramProps) {
  const {
    histogram,
    signedMeanOffsetMs,
    biasLabel,
    withinPocketTarget,
    timingSdMs,
    appliedLatencyMs,
    clickOnMeanMs,
    clickOnSdMs,
    gapMutedMeanMs,
    gapMutedSdMs,
  } = evaluation;

  const maxCount = Math.max(1, ...histogram.map((b) => b.count));
  const svgW = 580;
  const svgH = 156;
  const padLeft = 24;
  const padRight = 24;
  const padTop = 18;
  const padBottom = 30;
  const chartW = svgW - padLeft - padRight;
  const chartH = svgH - padTop - padBottom;
  const slotW = chartW / Math.max(1, histogram.length);
  const barW = Math.max(24, slotW - 14);

  const biasText =
    biasLabel === "rushing"
      ? "Rushing (Early)"
      : biasLabel === "dragging"
        ? "Dragging (Late)"
        : "In Pocket";
  const biasColor =
    biasLabel === "in_pocket"
      ? "var(--studio-success)"
      : biasLabel === "rushing"
        ? "var(--studio-accent)"
        : "var(--studio-warning)";

  return (
    <div
      data-testid="timing-offset-histogram"
      className="flex flex-col gap-3 rounded-xl p-3.5"
      style={{
        backgroundColor: "var(--studio-well)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Separated Feel (Bias) vs Consistency (SD) Banner */}
      <div className="grid gap-2.5 sm:grid-cols-3">
        <div
          data-testid="timing-signed-bias-card"
          className="rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-rail)",
            border: `1px solid ${withinPocketTarget ? "var(--studio-success)" : biasColor}`,
          }}
        >
          <div
            className="text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Signed Mean Bias (Feel / Pocket)
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2 font-mono tabular-nums">
            <span className="text-lg font-bold" style={{ color: biasColor }}>
              {signedMeanOffsetMs !== null
                ? `${signedMeanOffsetMs >= 0 ? "+" : ""}${signedMeanOffsetMs.toFixed(1)} ms`
                : "—"}
            </span>
            <span
              data-testid="timing-bias-label"
              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: "var(--studio-surface)",
                color: biasColor,
              }}
            >
              {biasText}
            </span>
          </div>
          <div
            className="mt-1 font-mono text-[10px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Target: within ±{toleranceMs} ms
          </div>
        </div>

        <div
          data-testid="timing-consistency-sd-card"
          className="rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-rail)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div
            className="text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Consistency (SD — Separate from Bias)
          </div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums">
            {timingSdMs !== null ? `±${timingSdMs.toFixed(1)} ms` : "—"}
          </div>
          <div
            className="mt-1 font-mono text-[10px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Lower SD = tighter groove consistency
          </div>
        </div>

        <div
          data-testid="timing-latency-badge-card"
          className="rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-rail)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div
            className="text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Device Latency &amp; Gap-Click Split
          </div>
          <div className="mt-1 font-mono text-xs font-semibold tabular-nums">
            Device offset: -{appliedLatencyMs.toFixed(1)} ms applied
          </div>
          <div
            className="mt-1 font-mono text-[10px] tabular-nums"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            {gapMutedMeanMs !== null ? (
              <>
                Click ON: {clickOnMeanMs !== null ? `${clickOnMeanMs >= 0 ? "+" : ""}${clickOnMeanMs}ms (SD ${clickOnSdMs})` : "—"} ·
                Gap Muted: {gapMutedMeanMs >= 0 ? "+" : ""}
                {gapMutedMeanMs}ms (SD {gapMutedSdMs})
              </>
            ) : (
              <>
                Range: {evaluation.minOffsetMs ?? 0}ms to{" "}
                {evaluation.maxOffsetMs ?? 0}ms · {evaluation.hitCount}/
                {evaluation.plan.expectedNotes.length} in pocket
              </>
            )}
          </div>
        </div>
      </div>

      {/* Histogram SVG */}
      <figure className="m-0 flex flex-col gap-1">
        <svg
          role="img"
          aria-label={`Per-note early and late onset offset histogram centered at 0 ms with signed mean ${signedMeanOffsetMs ?? 0} ms and SD ${timingSdMs ?? 0} ms`}
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="h-40 w-full rounded-lg"
          style={{
            backgroundColor: "var(--studio-bg)",
            border: "1px solid var(--studio-border)",
          }}
        >
          {/* Baseline */}
          <line
            x1={padLeft}
            y1={padTop + chartH}
            x2={svgW - padRight}
            y2={padTop + chartH}
            stroke="oklch(0.32 0 0)"
            strokeWidth={1.2}
          />

          {/* Center 0ms vertical marker */}
          <line
            x1={svgW / 2}
            y1={padTop}
            x2={svgW / 2}
            y2={padTop + chartH}
            stroke="var(--studio-success)"
            strokeWidth={1}
            strokeDasharray="3 3"
            opacity={0.7}
          />

          {histogram.map((bucket, idx) => {
            const xCenter = padLeft + idx * slotW + slotW / 2;
            const h = (bucket.count / maxCount) * (chartH - 12);
            const y = padTop + chartH - h;
            const fill = bucket.isPocket
              ? "var(--studio-success)"
              : idx < 3
                ? "var(--studio-accent)"
                : "var(--studio-warning)";
            return (
              <g key={bucket.id}>
                <rect
                  x={xCenter - barW / 2}
                  y={bucket.count > 0 ? y : padTop + chartH - 2}
                  width={barW}
                  height={bucket.count > 0 ? Math.max(4, h) : 2}
                  rx={3}
                  fill={fill}
                  fillOpacity={bucket.count > 0 ? 0.85 : 0.25}
                />
                {bucket.count > 0 ? (
                  <text
                    x={xCenter}
                    y={y - 5}
                    textAnchor="middle"
                    fontSize={10}
                    fontWeight={700}
                    fontFamily="var(--font-mono)"
                    fill="var(--studio-ink)"
                  >
                    {bucket.count}
                  </text>
                ) : null}
                <text
                  x={xCenter}
                  y={svgH - 10}
                  textAnchor="middle"
                  fontSize={9}
                  fontFamily="var(--font-mono)"
                  fill={
                    bucket.isPocket
                      ? "var(--studio-success)"
                      : "oklch(0.62 0 0)"
                  }
                >
                  {bucket.label}
                </text>
              </g>
            );
          })}
        </svg>
        <figcaption
          className="flex justify-between font-mono text-[10px]"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          <span>← Early / Rushing (negative ms)</span>
          <span>Green = ±{toleranceMs} ms Pocket Zone</span>
          <span>Late / Dragging (positive ms) →</span>
        </figcaption>
      </figure>
    </div>
  );
}
