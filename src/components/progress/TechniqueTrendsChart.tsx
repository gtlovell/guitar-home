"use client";

import React, { useMemo, useState } from "react";
import type { TechniqueTrendPoint } from "@/core";

type TrendMetricId = "bend" | "vibrato" | "timing" | "legato";

interface TechniqueTrendsChartProps {
  weeklyTrends: readonly TechniqueTrendPoint[];
  recentAttemptTrends: readonly TechniqueTrendPoint[];
}

const METRIC_TABS: readonly {
  id: TrendMetricId;
  label: string;
  unit: string;
  subtitle: string;
  targetLabel: string;
}[] = [
  {
    id: "bend",
    label: "Bend Cents Error",
    unit: "¢",
    subtitle: "Mean absolute peak error (lower is tighter)",
    targetLabel: "Target ≤ 10¢",
  },
  {
    id: "vibrato",
    label: "Vibrato Evenness",
    unit: "/100",
    subtitle: "Rate zone (4–7 Hz), width stability, cycle evenness",
    targetLabel: "Target ≥ 85",
  },
  {
    id: "timing",
    label: "Timing Bias & SD",
    unit: " ms",
    subtitle: "Signed bias (teal) plotted separately from consistency SD (amber)",
    targetLabel: "Pocket ±15 ms",
  },
  {
    id: "legato",
    label: "Legato Evenness",
    unit: "/100",
    subtitle: "Inter-onset timing + picked vs H/P amplitude balance",
    targetLabel: "Target ≥ 85",
  },
];

const CHART_W = 540;
const CHART_H = 190;
const PAD = { top: 18, right: 18, bottom: 28, left: 42 };

export function TechniqueTrendsChart({
  weeklyTrends,
  recentAttemptTrends,
}: TechniqueTrendsChartProps) {
  const [activeMetric, setActiveMetric] = useState<TrendMetricId>("bend");
  const [cadence, setCadence] = useState<"weekly" | "takes">("weekly");

  const activeMeta = METRIC_TABS.find((t) => t.id === activeMetric)!;

  // Auto-select recent takes view if weekly only has 0-1 populated weeks and recent takes has >= 2
  const effectiveCadence = useMemo(() => {
    if (cadence === "takes") return "takes";
    const populatedWeeks = weeklyTrends.filter((w) => w.sampleCount > 0).length;
    if (populatedWeeks <= 1 && recentAttemptTrends.length >= 2) {
      return "takes";
    }
    return "weekly";
  }, [cadence, weeklyTrends, recentAttemptTrends.length]);

  const series =
    effectiveCadence === "takes" && recentAttemptTrends.length > 0
      ? recentAttemptTrends
      : weeklyTrends;

  const plotW = CHART_W - PAD.left - PAD.right;
  const plotH = CHART_H - PAD.top - PAD.bottom;

  const { primaryPoints, secondaryPoints, yMin, yMax, targetLineY, zeroLineY } =
    useMemo(() => {
      const getX = (idx: number) =>
        series.length <= 1
          ? PAD.left + plotW / 2
          : PAD.left + (idx / (series.length - 1)) * plotW;

      if (activeMetric === "bend") {
        const vals = series
          .map((p) => p.bendCentsError)
          .filter((v): v is number => v !== null);
        const maxVal = Math.max(30, ...vals, 15);
        const mapY = (v: number) => PAD.top + (1 - v / maxVal) * plotH;
        return {
          primaryPoints: series
            .map((p, idx) =>
              p.bendCentsError !== null
                ? { x: getX(idx), y: mapY(p.bendCentsError), value: p.bendCentsError, label: p.label }
                : null,
            )
            .filter((p): p is NonNullable<typeof p> => p !== null),
          secondaryPoints: [] as Array<{ x: number; y: number; value: number; label: string }>,
          yMin: 0,
          yMax: Math.round(maxVal),
          targetLineY: mapY(10),
          zeroLineY: null as number | null,
        };
      }

      if (activeMetric === "timing") {
        const biases = series
          .map((p) => p.timingOffsetMs)
          .filter((v): v is number => v !== null);
        const sds = series
          .map((p) => p.timingSdMs)
          .filter((v): v is number => v !== null);
        const absMax = Math.max(
          30,
          ...biases.map((b) => Math.abs(b)),
          ...sds,
        );
        const minV = -Math.ceil(absMax / 10) * 10;
        const maxV = Math.ceil(absMax / 10) * 10;
        const mapY = (v: number) =>
          PAD.top + (1 - (v - minV) / Math.max(1, maxV - minV)) * plotH;

        return {
          primaryPoints: series
            .map((p, idx) =>
              p.timingOffsetMs !== null
                ? { x: getX(idx), y: mapY(p.timingOffsetMs), value: p.timingOffsetMs, label: p.label }
                : null,
            )
            .filter((p): p is NonNullable<typeof p> => p !== null),
          secondaryPoints: series
            .map((p, idx) =>
              p.timingSdMs !== null
                ? { x: getX(idx), y: mapY(p.timingSdMs), value: p.timingSdMs, label: p.label }
                : null,
            )
            .filter((p): p is NonNullable<typeof p> => p !== null),
          yMin: minV,
          yMax: maxV,
          targetLineY: mapY(15),
          zeroLineY: mapY(0),
        };
      }

      // 0..100 score metrics (vibrato or legato)
      const mapY = (v: number) => PAD.top + (1 - v / 100) * plotH;
      const pts = series
        .map((p, idx) => {
          const val =
            activeMetric === "vibrato" ? p.vibratoEvenness : p.legatoEvenness;
          return val !== null
            ? { x: getX(idx), y: mapY(val), value: val, label: p.label }
            : null;
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

      return {
        primaryPoints: pts,
        secondaryPoints: [] as Array<{ x: number; y: number; value: number; label: string }>,
        yMin: 0,
        yMax: 100,
        targetLineY: mapY(85),
        zeroLineY: null as number | null,
      };
    }, [activeMetric, plotH, plotW, series]);

  const primaryPolyline = primaryPoints
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const secondaryPolyline = secondaryPoints
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  const latestPrimary = primaryPoints[primaryPoints.length - 1] ?? null;
  const latestSecondary = secondaryPoints[secondaryPoints.length - 1] ?? null;

  return (
    <section
      aria-labelledby="technique-trends-heading"
      data-testid="progress-technique-trends"
      className="flex flex-col justify-between gap-4 rounded-xl p-5"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="technique-trends-heading" className="m-0 text-sm font-semibold">
            Multi-Week Technique Trends
          </h2>
          <p
            className="m-0 mt-0.5 text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            {activeMeta.subtitle}
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg p-0.5" style={{ backgroundColor: "var(--studio-well)", border: "1px solid var(--studio-border)" }}>
          <button
            type="button"
            onClick={() => setCadence("weekly")}
            className="rounded-md px-2 py-1 text-[11px] font-medium"
            style={{
              backgroundColor:
                effectiveCadence === "weekly" ? "var(--studio-surface)" : "transparent",
              color:
                effectiveCadence === "weekly"
                  ? "var(--studio-ink)"
                  : "var(--studio-ink-muted)",
            }}
          >
            8 Weeks
          </button>
          <button
            type="button"
            onClick={() => setCadence("takes")}
            className="rounded-md px-2 py-1 text-[11px] font-medium"
            style={{
              backgroundColor:
                effectiveCadence === "takes" ? "var(--studio-surface)" : "transparent",
              color:
                effectiveCadence === "takes"
                  ? "var(--studio-ink)"
                  : "var(--studio-ink-muted)",
            }}
          >
            Recent Takes
          </button>
        </div>
      </div>

      {/* Accessible metric tabs */}
      <div
        role="tablist"
        aria-label="Technique trend metric"
        className="flex flex-wrap gap-1 border-b pb-1"
        style={{ borderColor: "var(--studio-border)" }}
      >
        {METRIC_TABS.map((tab) => {
          const selected = activeMetric === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`trend-tab-${tab.id}`}
              onClick={() => setActiveMetric(tab.id)}
              className="studio-tab rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors"
              style={{
                color: selected ? "var(--studio-ink)" : "var(--studio-ink-muted)",
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* SVG Line Chart */}
      <div
        className="rounded-lg p-3"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
        }}
      >
        {primaryPoints.length === 0 ? (
          <div
            className="flex h-[170px] flex-col items-center justify-center gap-1 text-center text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            <p className="m-0 font-medium" style={{ color: "var(--studio-ink-secondary)" }}>
              No {activeMeta.label.toLowerCase()} measurements yet
            </p>
            <p className="m-0">
              Complete a scored {activeMetric} drill take to plot multi-week trends.
            </p>
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            role="img"
            aria-label={`${activeMeta.label} trend chart`}
            className="h-auto w-full"
          >
            {/* Horizontal grid lines */}
            {[0, 0.5, 1].map((frac) => {
              const y = PAD.top + frac * plotH;
              const val = Math.round(yMax - frac * (yMax - yMin));
              return (
                <g key={frac}>
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={CHART_W - PAD.right}
                    y2={y}
                    stroke="var(--studio-border)"
                    strokeWidth={0.75}
                    strokeOpacity={0.7}
                  />
                  <text
                    x={PAD.left - 8}
                    y={y}
                    textAnchor="end"
                    dominantBaseline="central"
                    fontSize={10}
                    fill="var(--studio-ink-muted)"
                    fontFamily="var(--font-mono)"
                  >
                    {val}
                  </text>
                </g>
              );
            })}

            {/* Zero baseline for signed timing bias */}
            {zeroLineY !== null ? (
              <line
                x1={PAD.left}
                y1={zeroLineY}
                x2={CHART_W - PAD.right}
                y2={zeroLineY}
                stroke="var(--studio-ink-muted)"
                strokeWidth={1}
                strokeOpacity={0.65}
              />
            ) : null}

            {/* Target threshold reference line */}
            <line
              x1={PAD.left}
              y1={targetLineY}
              x2={CHART_W - PAD.right}
              y2={targetLineY}
              stroke="var(--studio-success)"
              strokeWidth={1.1}
              strokeDasharray="4 3"
              strokeOpacity={0.75}
            />
            <text
              x={CHART_W - PAD.right}
              y={Math.max(PAD.top + 8, targetLineY - 5)}
              textAnchor="end"
              fontSize={10}
              fill="var(--studio-success)"
              fontFamily="var(--font-mono)"
            >
              {activeMeta.targetLabel}
            </text>

            {/* Secondary line (Timing SD) */}
            {secondaryPoints.length > 1 ? (
              <polyline
                fill="none"
                stroke="var(--studio-primary-text)"
                strokeWidth={2}
                strokeDasharray="5 3"
                points={secondaryPolyline}
              />
            ) : null}

            {/* Primary line */}
            {primaryPoints.length > 1 ? (
              <polyline
                fill="none"
                stroke="var(--studio-accent)"
                strokeWidth={2.25}
                points={primaryPolyline}
              />
            ) : null}

            {/* Data point markers */}
            {secondaryPoints.map((pt, i) => (
              <circle
                key={`sec-${i}`}
                cx={pt.x}
                cy={pt.y}
                r={3.5}
                fill="var(--studio-primary-text)"
                stroke="var(--studio-well)"
                strokeWidth={1.2}
              >
                <title>{`${pt.label}: SD ${pt.value} ms`}</title>
              </circle>
            ))}

            {primaryPoints.map((pt, i) => (
              <circle
                key={`pri-${i}`}
                cx={pt.x}
                cy={pt.y}
                r={4}
                fill="var(--studio-accent)"
                stroke="var(--studio-well)"
                strokeWidth={1.4}
              >
                <title>{`${pt.label}: ${pt.value}${activeMeta.unit}`}</title>
              </circle>
            ))}

            {/* X-axis tick labels */}
            {series.map((bucket, idx) => {
              const step = Math.max(1, Math.ceil(series.length / 6));
              if (idx % step !== 0 && idx !== series.length - 1) return null;
              const x =
                series.length <= 1
                  ? PAD.left + plotW / 2
                  : PAD.left + (idx / (series.length - 1)) * plotW;
              return (
                <text
                  key={bucket.bucketKey}
                  x={x}
                  y={CHART_H - 8}
                  textAnchor="middle"
                  fontSize={10}
                  fill="var(--studio-ink-muted)"
                  fontFamily="var(--font-mono)"
                >
                  {bucket.label}
                </text>
              );
            })}
          </svg>
        )}
      </div>

      {/* Footer readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs tabular-nums">
        <span style={{ color: "var(--studio-ink-secondary)" }}>
          {latestPrimary
            ? activeMetric === "timing"
              ? `Latest bias: ${latestPrimary.value >= 0 ? "+" : ""}${latestPrimary.value} ms${
                  latestSecondary ? ` · SD ±${latestSecondary.value} ms` : ""
                }`
              : `Latest ${activeMeta.label.toLowerCase()}: ${latestPrimary.value}${activeMeta.unit}`
            : `Target: ${activeMeta.targetLabel}`}
        </span>
        <span style={{ color: "var(--studio-ink-muted)" }}>
          {primaryPoints.length} data point{primaryPoints.length === 1 ? "" : "s"}
        </span>
      </div>
    </section>
  );
}
