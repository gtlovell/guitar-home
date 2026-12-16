"use client";

import React from "react";
import Link from "next/link";
import { ArrowUpRight, Gauge, RotateCcw, TrendingUp } from "lucide-react";
import type { CleanTempoCeiling } from "@/core";

interface CleanTempoCeilingsPanelProps {
  ceilings: readonly CleanTempoCeiling[];
}

function targetLaunchHref(item: CleanTempoCeiling): string {
  const speedQuery =
    item.cue.action === "retry_80"
      ? `speed=${item.cue.recommendedSpeedPercent}`
      : "";
  if (item.targetType === "drill") {
    const tab =
      item.drillType === "vibrato" ||
      item.drillType === "legato" ||
      item.drillType === "timing"
        ? item.drillType
        : "bend";
    return speedQuery ? `/drills?tab=${tab}&${speedQuery}` : `/drills?tab=${tab}`;
  }
  if (item.targetType === "phrase") {
    return "/improv";
  }
  return speedQuery ? `/songs?${speedQuery}` : "/songs";
}

export function CleanTempoCeilingsPanel({
  ceilings,
}: CleanTempoCeilingsPanelProps) {
  const maxBpm = Math.max(
    140,
    ...ceilings.map((c) => Math.max(c.ceilingBpm ?? 0, c.bestSinglePassBpm ?? 0)),
  );

  return (
    <section
      aria-labelledby="clean-ceilings-heading"
      data-testid="progress-clean-tempo-ceilings"
      className="flex flex-col gap-4 rounded-xl p-5"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="clean-ceilings-heading" className="m-0 text-sm font-semibold">
            Clean Tempo Ceilings (3 Clean Passes)
          </h2>
          <p
            className="m-0 mt-0.5 text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Highest effective BPM achieving ≥ 85% accuracy across at least 3 clean passes
          </p>
        </div>
        <span
          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-[11px] tabular-nums"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink-secondary)",
          }}
        >
          <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{ceilings.length} tracked targets</span>
        </span>
      </div>

      {ceilings.length === 0 ? (
        <div
          className="rounded-lg px-4 py-6 text-center text-xs"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px dashed var(--studio-border)",
            color: "var(--studio-ink-muted)",
          }}
        >
          Score 3 clean takes (≥ 85%) on any drill, lesson loop, or phrase to lock in your first clean tempo ceiling.
        </div>
      ) : (
        <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-2">
          {ceilings.slice(0, 8).map((item) => {
            const ceilingPct = item.ceilingBpm
              ? Math.min(100, Math.round((item.ceilingBpm / maxBpm) * 100))
              : 0;
            const bestPct = item.bestSinglePassBpm
              ? Math.min(100, Math.round((item.bestSinglePassBpm / maxBpm) * 100))
              : 0;

            const cueColor =
              item.cue.action === "bump_tempo"
                ? "var(--studio-success)"
                : item.cue.action === "retry_80"
                  ? "var(--studio-warning)"
                  : "var(--studio-accent)";

            return (
              <li
                key={`${item.targetType}-${item.targetId}`}
                data-testid={`tempo-ceiling-card-${item.targetId}`}
                className="flex flex-col justify-between gap-3 rounded-lg p-3.5"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold">
                      {item.label}
                    </div>
                    <div
                      className="mt-0.5 font-mono text-[11px] tabular-nums"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      {item.cleanPassCount} clean pass
                      {item.cleanPassCount === 1 ? "" : "es"} /{" "}
                      {item.totalScoredAttempts} takes · Latest{" "}
                      {Math.round(item.latestScore)}/100
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono tabular-nums">
                    <div
                      className="text-sm font-bold"
                      style={{
                        color: item.ceilingBpm
                          ? "var(--studio-primary-text)"
                          : "var(--studio-ink-secondary)",
                      }}
                    >
                      {item.ceilingBpm ? `${item.ceilingBpm} BPM` : "Building…"}
                    </div>
                    <div
                      className="text-[10px]"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      {item.ceilingBpm
                        ? "3-pass ceiling"
                        : `${item.cleanPassCount}/3 clean`}
                    </div>
                  </div>
                </div>

                {/* Horizontal ceiling bar */}
                <div
                  className="relative h-2 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: "var(--studio-surface)" }}
                  aria-hidden="true"
                >
                  {bestPct > 0 ? (
                    <div
                      className="absolute inset-y-0 left-0 rounded-full"
                      style={{
                        width: `${bestPct}%`,
                        backgroundColor: "var(--studio-border-strong)",
                      }}
                    />
                  ) : null}
                  {ceilingPct > 0 ? (
                    <div
                      className="absolute inset-y-0 left-0 rounded-full"
                      style={{
                        width: `${ceilingPct}%`,
                        backgroundColor: "var(--studio-primary)",
                      }}
                    />
                  ) : null}
                </div>

                {/* Actionable tempo progression cue */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span
                    className="inline-flex items-center gap-1 font-medium"
                    style={{ color: cueColor }}
                  >
                    {item.cue.action === "bump_tempo" ? (
                      <TrendingUp aria-hidden="true" className="h-3.5 w-3.5" />
                    ) : item.cue.action === "retry_80" ? (
                      <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                    ) : null}
                    <span>{item.cue.label}</span>
                  </span>

                  <Link
                    href={targetLaunchHref(item)}
                    className="inline-flex items-center gap-1 font-medium"
                    style={{ color: "var(--studio-ink-secondary)" }}
                  >
                    <span>Practice</span>
                    <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
                  </Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
