"use client";

import React, { useEffect, useState } from "react";
import type { Attempt, AttemptScore, Drill, SkillSnapshot } from "@/core";

interface EnrichedProgressAttempt extends Attempt {
  score: AttemptScore | null;
  noteResultCount: number;
  drill: Drill | null;
}

interface ProgressApiResponse {
  sessionCount: number;
  attemptCount: number;
  scoredAttemptCount: number;
  latestBySkill: Record<string, { value: number; date: string; count: number }>;
  recentAttempts: EnrichedProgressAttempt[];
  skillSnapshots: SkillSnapshot[];
}

const SKILL_TARGETS = [
  {
    key: "pitch_accuracy",
    skill: "Pitch accuracy",
    definition: "Notes within ±20 cents of target (excluding active bends)",
    target: "90%+",
    format: (v: number) => `${v.toFixed(1)}%`,
  },
  {
    key: "bend_accuracy",
    skill: "Bend intonation",
    definition: "Absolute cents error at bend peak vs target interval",
    target: "≤ 10 cents",
    format: (v: number) => `${v.toFixed(1)}/100`,
  },
  {
    key: "vibrato_score",
    skill: "Vibrato quality",
    definition: "Oscillation rate (4-7 Hz), width stability, cycle evenness",
    target: "Evenness 85+",
    format: (v: number) => `${v.toFixed(1)}/100`,
  },
  {
    key: "timing_offset_ms",
    skill: "Timing offset & SD",
    definition: "Signed onset bias vs beat grid reported separately from SD",
    target: "Within ±15 ms",
    format: (v: number, sd?: number) =>
      `${v >= 0 ? "+" : ""}${v.toFixed(1)} ms${sd !== undefined ? ` · SD ±${sd.toFixed(1)} ms` : ""}`,
  },
  {
    key: "legato_evenness",
    skill: "Legato evenness",
    definition: "Inter-onset interval and note-level balance on H/P runs",
    target: "Low variance",
    format: (v: number) => `${v.toFixed(1)}/100`,
  },
  {
    key: "chord_tone_targeting",
    skill: "Chord-tone targeting",
    definition: "Strong-beat landings on chord tones or prepared tensions",
    target: "Style-dependent",
    format: (v: number) => `${v.toFixed(1)}%`,
  },
] as const;

export function ProgressOverviewClient() {
  const [data, setData] = useState<ProgressApiResponse | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/progress", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: ProgressApiResponse | null) => {
        if (active && payload) setData(payload);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const timingSdLatest = data?.latestBySkill["timing_sd_ms"]?.value;

  return (
    <div className="flex flex-col gap-6">
      <section
        aria-labelledby="metrics-table-heading"
        data-testid="progress-benchmarks-section"
        className="rounded-xl p-5"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 id="metrics-table-heading" className="m-0 text-sm font-semibold">
            Scoring benchmarks &amp; clean tempo ceilings
          </h2>
          <span
            data-testid="progress-attempts-counter"
            className="font-mono text-xs tabular-nums"
            style={{ color: "var(--studio-accent)" }}
          >
            {data
              ? `${data.scoredAttemptCount} scored takes · ${data.sessionCount} sessions`
              : "AttemptScore & SkillSnapshot schema active"}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <caption className="sr-only">
              Guitar Home skill benchmarks and latest persisted snapshot scores
            </caption>
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-muted)",
                }}
              >
                <th scope="col" className="py-2.5 pr-4 font-medium">
                  Skill
                </th>
                <th scope="col" className="py-2.5 pr-4 font-medium">
                  Measurement
                </th>
                <th scope="col" className="py-2.5 pr-4 font-medium">
                  Target
                </th>
                <th scope="col" className="py-2.5 text-right font-medium">
                  Latest Measured
                </th>
              </tr>
            </thead>
            <tbody>
              {SKILL_TARGETS.map((row) => {
                const latest = data?.latestBySkill[row.key];
                const formatted = latest
                  ? row.key === "timing_offset_ms"
                    ? row.format(latest.value, timingSdLatest)
                    : row.format(latest.value)
                  : "No takes recorded yet";
                return (
                  <tr
                    key={row.skill}
                    data-testid={`progress-skill-row-${row.key}`}
                    style={{ borderBottom: "1px solid var(--studio-border)" }}
                  >
                    <td className="py-3 pr-4 font-medium">{row.skill}</td>
                    <td
                      className="py-3 pr-4"
                      style={{ color: "var(--studio-ink-secondary)" }}
                    >
                      {row.definition}
                    </td>
                    <td
                      className="py-3 pr-4 font-mono tabular-nums"
                      style={{ color: "var(--studio-accent)" }}
                    >
                      {row.target}
                    </td>
                    <td
                      className="py-3 text-right font-mono tabular-nums"
                      style={{
                        color: latest
                          ? "var(--studio-ink)"
                          : "var(--studio-ink-muted)",
                      }}
                    >
                      {formatted}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {data && data.recentAttempts.length > 0 ? (
        <section
          aria-labelledby="recent-takes-heading"
          data-testid="progress-recent-attempts"
          className="rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <h2
            id="recent-takes-heading"
            className="m-0 mb-3 text-sm font-semibold"
          >
            Recent Scored Takes ({data.recentAttempts.length})
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
              <caption className="sr-only">
                Recent persisted drill and lesson attempts
              </caption>
              <thead>
                <tr
                  style={{
                    borderBottom: "1px solid var(--studio-border)",
                    color: "var(--studio-ink-muted)",
                  }}
                >
                  <th scope="col" className="py-2 pr-3">
                    Target
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Tempo / Speed
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Overall
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Timing Bias / SD
                  </th>
                  <th scope="col" className="py-2">
                    Notes Logged
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.recentAttempts.slice(0, 10).map((att) => (
                  <tr
                    key={att.id}
                    style={{ borderBottom: "1px solid var(--studio-border)" }}
                  >
                    <td className="py-2 pr-3 font-semibold">
                      {att.target_type.toUpperCase()} · {att.target_id}
                    </td>
                    <td className="py-2 pr-3">
                      {att.tempo} BPM · {Math.round(att.speed * 100)}%
                    </td>
                    <td
                      className="py-2 pr-3 font-bold"
                      style={{ color: "var(--studio-primary-text)" }}
                    >
                      {att.score ? `${Math.round(att.score.overall)}/100` : "—"}
                    </td>
                    <td className="py-2 pr-3">
                      {att.score?.timing_offset_ms !== null &&
                      att.score?.timing_offset_ms !== undefined
                        ? `${att.score.timing_offset_ms >= 0 ? "+" : ""}${att.score.timing_offset_ms}ms / SD ${att.score.timing_sd_ms ?? 0}ms`
                        : "—"}
                    </td>
                    <td className="py-2">{att.noteResultCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
