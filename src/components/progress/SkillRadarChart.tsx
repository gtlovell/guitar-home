"use client";

import React, { useState } from "react";
import type { SkillBalanceRadarPoint } from "@/core";

interface SkillRadarChartProps {
  points: readonly SkillBalanceRadarPoint[];
}

const SIZE = 260;
const CENTER = SIZE / 2;
const RADIUS = 88;
const RINGS = [25, 50, 75, 100] as const;

function polarToCartesian(
  angleRad: number,
  radius: number,
): { x: number; y: number } {
  return {
    x: CENTER + radius * Math.cos(angleRad),
    y: CENTER + radius * Math.sin(angleRad),
  };
}

export function SkillRadarChart({ points }: SkillRadarChartProps) {
  const [selectedAxis, setSelectedAxis] = useState<string | null>(null);
  const count = Math.max(3, points.length);
  const hasAnyData = points.some((p) => p.hasData);

  const angleForIndex = (idx: number) => -Math.PI / 2 + (idx * 2 * Math.PI) / count;

  const polygonPoints = points
    .map((pt, idx) => {
      const r = ((pt.hasData ? pt.value : 8) / 100) * RADIUS;
      const { x, y } = polarToCartesian(angleForIndex(idx), r);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const targetPoints = points
    .map((_, idx) => {
      const r = 0.85 * RADIUS;
      const { x, y } = polarToCartesian(angleForIndex(idx), r);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const activePoint =
    points.find((p) => p.axis === selectedAxis) ??
    points.find((p) => p.hasData) ??
    points[0] ??
    null;

  return (
    <section
      aria-labelledby="skill-radar-heading"
      data-testid="progress-skill-radar"
      className="flex flex-col justify-between gap-4 rounded-xl p-5"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="skill-radar-heading" className="m-0 text-sm font-semibold">
            Skill Balance Radar
          </h2>
          <p
            className="m-0 mt-0.5 text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Normalized 0–100 from persisted SkillSnapshot history (dashed ring = 85 target)
          </p>
        </div>
        {activePoint ? (
          <div
            className="rounded-md px-2.5 py-1 font-mono text-[11px] tabular-nums"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-accent)",
            }}
          >
            {activePoint.label}:{" "}
            {activePoint.hasData ? `${activePoint.value.toFixed(0)}/100` : "—"}
          </div>
        ) : null}
      </div>

      <div className="grid items-center gap-4 sm:grid-cols-[240px_1fr]">
        <div className="flex justify-center">
          <svg
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            width={SIZE}
            height={SIZE}
            role="img"
            aria-label={`Skill balance radar across ${points.map((p) => `${p.label} ${p.hasData ? Math.round(p.value) : "no data"}`).join(", ")}`}
            className="h-auto w-full max-w-[240px]"
          >
            {/* Concentric polygon grid rings */}
            {RINGS.map((ring) => {
              const ringPts = points
                .map((_, idx) => {
                  const { x, y } = polarToCartesian(
                    angleForIndex(idx),
                    (ring / 100) * RADIUS,
                  );
                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(" ");
              return (
                <polygon
                  key={ring}
                  points={ringPts}
                  fill="none"
                  stroke="var(--studio-border)"
                  strokeWidth={ring === 100 ? 1.2 : 0.8}
                  strokeOpacity={0.85}
                />
              );
            })}

            {/* Axis spokes */}
            {points.map((pt, idx) => {
              const end = polarToCartesian(angleForIndex(idx), RADIUS);
              return (
                <line
                  key={pt.axis}
                  x1={CENTER}
                  y1={CENTER}
                  x2={end.x}
                  y2={end.y}
                  stroke="var(--studio-border)"
                  strokeWidth={0.8}
                />
              );
            })}

            {/* 85% clean proficiency reference ring */}
            <polygon
              points={targetPoints}
              fill="none"
              stroke="var(--studio-primary-text)"
              strokeWidth={1.1}
              strokeDasharray="4 3"
              strokeOpacity={0.6}
            />

            {/* Measured skill balance polygon */}
            {hasAnyData ? (
              <polygon
                points={polygonPoints}
                fill="var(--studio-accent)"
                fillOpacity={0.22}
                stroke="var(--studio-accent)"
                strokeWidth={2}
              />
            ) : null}

            {/* Axis vertices and labels */}
            {points.map((pt, idx) => {
              const angle = angleForIndex(idx);
              const valRadius = ((pt.hasData ? pt.value : 8) / 100) * RADIUS;
              const vertex = polarToCartesian(angle, valRadius);
              const labelPos = polarToCartesian(angle, RADIUS + 22);
              const isSelected = activePoint?.axis === pt.axis;

              return (
                <g key={pt.axis}>
                  {pt.hasData ? (
                    <circle
                      cx={vertex.x}
                      cy={vertex.y}
                      r={isSelected ? 5 : 3.5}
                      fill={
                        isSelected
                          ? "var(--studio-primary-text)"
                          : "var(--studio-accent)"
                      }
                      stroke="var(--studio-bg)"
                      strokeWidth={1.5}
                      className="cursor-pointer"
                      onClick={() => setSelectedAxis(pt.axis)}
                    />
                  ) : null}
                  <text
                    x={labelPos.x}
                    y={labelPos.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={11}
                    fontWeight={isSelected ? 600 : 500}
                    fill={
                      isSelected
                        ? "var(--studio-ink)"
                        : pt.hasData
                          ? "var(--studio-ink-secondary)"
                          : "var(--studio-ink-muted)"
                    }
                    className="cursor-pointer select-none"
                    onClick={() => setSelectedAxis(pt.axis)}
                  >
                    {pt.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Accessible skill axis breakdown list */}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {points.map((pt) => {
            const isSelected = activePoint?.axis === pt.axis;
            return (
              <li key={pt.axis}>
                <button
                  type="button"
                  onClick={() => setSelectedAxis(pt.axis)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors"
                  style={{
                    backgroundColor: isSelected
                      ? "var(--studio-well)"
                      : "transparent",
                    border: `1px solid ${
                      isSelected
                        ? "var(--studio-border-strong)"
                        : "var(--studio-border)"
                    }`,
                  }}
                >
                  <div className="min-w-0">
                    <div className="font-medium">{pt.label}</div>
                    <div
                      className="truncate font-mono text-[11px] tabular-nums"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      {pt.rawDisplay}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                    {pt.delta !== null ? (
                      <span
                        className="text-[11px]"
                        style={{
                          color:
                            pt.delta >= 0
                              ? "var(--studio-success)"
                              : "var(--studio-warning)",
                        }}
                      >
                        {pt.delta >= 0 ? "+" : ""}
                        {pt.delta.toFixed(1)}
                      </span>
                    ) : null}
                    <span
                      className="font-semibold"
                      style={{
                        color: pt.hasData
                          ? "var(--studio-ink)"
                          : "var(--studio-ink-muted)",
                      }}
                    >
                      {pt.hasData ? `${Math.round(pt.value)}` : "—"}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
