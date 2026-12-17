"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  Clock,
  Eye,
  Flame,
  Gauge,
  Music2,
  Sparkles,
  Volume2,
} from "lucide-react";
import type {
  CleanTempoCeiling,
  PracticeConsistencyMetrics,
  ReviewItemUrgency,
  SessionLogSummary,
  SkillBalanceRadarPoint,
  SkillSnapshot,
  TechniqueTrendPoint,
  WeakSpotInsight,
} from "@/core";
import { AIPracticeCoachPanel } from "@/components/coach/AIPracticeCoachPanel";
import {
  AttemptDetailDialog,
  type DrilldownAttemptItem,
} from "./AttemptDetailDialog";
import { CleanTempoCeilingsPanel } from "./CleanTempoCeilingsPanel";
import { SkillRadarChart } from "./SkillRadarChart";
import { TechniqueTrendsChart } from "./TechniqueTrendsChart";

interface ProgressApiResponse {
  sessionCount: number;
  attemptCount: number;
  scoredAttemptCount: number;
  latestBySkill: Record<string, { value: number; date: string; count: number }>;
  recentAttempts: DrilldownAttemptItem[];
  skillSnapshots: SkillSnapshot[];
  consistency: PracticeConsistencyMetrics;
  cleanTempoCeilings: CleanTempoCeiling[];
  highestCeilingBpm: number | null;
  weeklyTrends: TechniqueTrendPoint[];
  recentAttemptTrends: TechniqueTrendPoint[];
  skillRadar: SkillBalanceRadarPoint[];
  weakSpots: WeakSpotInsight[];
  sessions: SessionLogSummary[];
  averageOverallScore: number | null;
  reviewQueue: Array<ReviewItemUrgency & { label: string }>;
  dueReviewCount: number;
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

type TargetTypeFilter = "all" | "drill" | "lesson" | "phrase" | "song";

export function ProgressOverviewClient() {
  const [data, setData] = useState<ProgressApiResponse | null>(null);
  const [targetFilter, setTargetFilter] = useState<TargetTypeFilter>("all");
  const [sessionFilter, setSessionFilter] = useState<string>("all");
  const [cleanOnly, setCleanOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedAttempt, setSelectedAttempt] =
    useState<DrilldownAttemptItem | null>(null);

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

  const filteredAttempts = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    return data.recentAttempts.filter((att) => {
      if (targetFilter !== "all" && att.target_type !== targetFilter) {
        return false;
      }
      if (sessionFilter !== "all" && att.session_id !== sessionFilter) {
        return false;
      }
      if (cleanOnly && (att.score?.overall ?? 0) < 85) {
        return false;
      }
      if (
        q &&
        !att.targetLabel.toLowerCase().includes(q) &&
        !att.target_id.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [cleanOnly, data, searchQuery, sessionFilter, targetFilter]);

  const timingSdLatest = data?.latestBySkill["timing_sd_ms"]?.value;
  const hasAttempts = (data?.attemptCount ?? 0) > 0;
  const last7Days = data?.consistency.dailyBreakdown.slice(-7) ?? [];
  const maxDailyMin = Math.max(10, ...last7Days.map((d) => d.minutes));

  return (
    <div className="flex flex-col gap-6" data-testid="progress-dashboard">
      {/* Clean Empty State when no takes exist yet */}
      {data && !hasAttempts ? (
        <section
          aria-labelledby="progress-empty-heading"
          data-testid="progress-empty-state"
          className="flex flex-col gap-4 rounded-xl p-6"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div>
            <h2
              id="progress-empty-heading"
              className="m-0 text-base font-semibold"
            >
              Record your first take to unlock studio telemetry
            </h2>
            <p
              className="m-0 mt-1 max-w-[65ch] text-xs leading-relaxed"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              As soon as you complete a scored technique drill, song lesson
              loop, or improv session, your weekly minutes, session streak,
              3-clean-pass tempo ceilings, trend charts, and skill balance radar
              will update automatically.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              href="/drills"
              data-testid="empty-jump-drills"
              className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Activity aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Run first technique drill</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/songs"
              data-testid="empty-jump-songs"
              className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              <Music2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Open Songs &amp; Lessons</span>
            </Link>
            <Link
              href="/improv"
              data-testid="empty-jump-improv"
              className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Start Improv session</span>
            </Link>
          </div>
        </section>
      ) : null}

      {/* Top KPI Summary Strip */}
      <section
        aria-label="Practice consistency KPIs"
        data-testid="progress-kpi-strip"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        {/* KPI 1: Weekly Practice Minutes */}
        <div
          data-testid="kpi-weekly-minutes"
          className="flex flex-col justify-between gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Weekly Practice
            </span>
            <Clock
              aria-hidden="true"
              className="h-4 w-4"
              style={{ color: "var(--studio-accent)" }}
            />
          </div>
          <div>
            <div className="font-mono text-2xl font-bold tabular-nums">
              {data ? `${Math.round(data.consistency.weeklyMinutes)} min` : "—"}
            </div>
            <div
              className="mt-0.5 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {data
                ? `${data.consistency.weeklyMinutesDelta >= 0 ? "+" : ""}${Math.round(data.consistency.weeklyMinutesDelta)} min vs prior 7d · ${data.consistency.activeDaysLast7}/7 active days`
                : "Loading consistency…"}
            </div>
          </div>
          {/* Mini 7-day bar sparkline */}
          <div
            className="flex h-6 items-end gap-1"
            aria-label="Last 7 days practice minutes"
          >
            {last7Days.map((day) => {
              const pct =
                day.minutes > 0
                  ? Math.max(18, Math.round((day.minutes / maxDailyMin) * 100))
                  : 10;
              return (
                <div
                  key={day.date}
                  title={`${day.date}: ${day.minutes} min (${day.attempts} takes)`}
                  className="flex-1 rounded-sm"
                  style={{
                    height: `${pct}%`,
                    backgroundColor:
                      day.minutes > 0
                        ? "var(--studio-accent)"
                        : "var(--studio-border)",
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* KPI 2: Session Streak */}
        <div
          data-testid="kpi-streak"
          className="flex flex-col justify-between gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Session Streak
            </span>
            <Flame
              aria-hidden="true"
              className="h-4 w-4"
              style={{ color: "var(--studio-primary-text)" }}
            />
          </div>
          <div>
            <div className="font-mono text-2xl font-bold tabular-nums">
              {data
                ? `${data.consistency.currentStreakDays} day${data.consistency.currentStreakDays === 1 ? "" : "s"}`
                : "—"}
            </div>
            <div
              className="mt-0.5 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {data
                ? `Best streak: ${data.consistency.longestStreakDays}d · ${data.sessionCount} session${data.sessionCount === 1 ? "" : "s"}`
                : "Loading streak…"}
            </div>
          </div>
          <div className="text-[11px]">
            <span
              className="inline-flex rounded-full px-2 py-0.5 font-mono font-medium"
              style={{
                backgroundColor: data?.consistency.practicedToday
                  ? "oklch(0.22 0.06 150)"
                  : "var(--studio-well)",
                color: data?.consistency.practicedToday
                  ? "var(--studio-success)"
                  : "var(--studio-ink-muted)",
              }}
            >
              {data?.consistency.practicedToday
                ? "Practiced today"
                : "Ready for today's session"}
            </span>
          </div>
        </div>

        {/* KPI 3: Clean Tempo Ceiling */}
        <div
          data-testid="kpi-clean-ceiling"
          className="flex flex-col justify-between gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Top Clean Ceiling
            </span>
            <Gauge
              aria-hidden="true"
              className="h-4 w-4"
              style={{ color: "var(--studio-primary-text)" }}
            />
          </div>
          <div>
            <div
              className="font-mono text-2xl font-bold tabular-nums"
              style={{ color: "var(--studio-primary-text)" }}
            >
              {data
                ? data.highestCeilingBpm !== null
                  ? `${data.highestCeilingBpm} BPM`
                  : "Building"
                : "—"}
            </div>
            <div
              className="mt-0.5 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {data
                ? `${data.cleanTempoCeilings.filter((c) => c.ceilingBpm !== null).length} verified (3 clean passes ≥ 85%)`
                : "Loading ceilings…"}
            </div>
          </div>
          <div
            className="font-mono text-[11px] tabular-nums"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            {data
              ? `${data.cleanTempoCeilings.length} tracked targets`
              : "—"}
          </div>
        </div>

        {/* KPI 4: Avg Take Score & Reviews Due */}
        <div
          data-testid="kpi-average-score"
          className="flex flex-col justify-between gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Avg Score &amp; Reviews
            </span>
            <Activity
              aria-hidden="true"
              className="h-4 w-4"
              style={{ color: "var(--studio-success)" }}
            />
          </div>
          <div>
            <div className="font-mono text-2xl font-bold tabular-nums">
              {data
                ? data.averageOverallScore !== null
                  ? `${Math.round(data.averageOverallScore)}/100`
                  : "—"
                : "—"}
            </div>
            <div
              className="mt-0.5 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {data
                ? `${data.scoredAttemptCount} scored takes · ${data.dueReviewCount} due reviews`
                : "Loading scores…"}
            </div>
          </div>
          <Link
            href="/"
            className="inline-flex items-center gap-1 text-[11px] font-medium"
            style={{ color: "var(--studio-primary-text)" }}
          >
            <span>Open Today&apos;s plan</span>
            <ArrowRight aria-hidden="true" className="h-3 w-3" />
          </Link>
        </div>
      </section>

      {/* Measured AI Practice Coach (M13 / LOV-290) */}
      <AIPracticeCoachPanel sessions={data?.sessions} />

      {/* Visual Charts Row: Skill Balance Radar + Multi-Week Technique Trends */}
      {data ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <SkillRadarChart points={data.skillRadar} />
          <TechniqueTrendsChart
            weeklyTrends={data.weeklyTrends}
            recentAttemptTrends={data.recentAttemptTrends}
          />
        </div>
      ) : null}

      {/* Clean Tempo Ceilings Panel */}
      {data ? (
        <CleanTempoCeilingsPanel ceilings={data.cleanTempoCeilings} />
      ) : null}

      {/* Filterable PracticeSession & Attempt Log with Replay + Drilldown */}
      {data && data.recentAttempts.length > 0 ? (
        <section
          aria-labelledby="recent-takes-heading"
          data-testid="progress-recent-attempts"
          className="flex flex-col gap-4 rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="recent-takes-heading" className="m-0 text-sm font-semibold">
                Practice Sessions &amp; Attempt Log ({filteredAttempts.length} of{" "}
                {data.recentAttempts.length})
              </h2>
              <p
                className="m-0 mt-0.5 text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Filter by target type, session, or clean passes, then inspect
                note-level diagnostics or replay recorded dry DI.
              </p>
            </div>
          </div>

          {/* Filter controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className="flex items-center gap-1 rounded-lg p-0.5"
              role="group"
              aria-label="Filter attempts by target type"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              {(["all", "drill", "lesson", "phrase", "song"] as const).map(
                (kind) => (
                  <button
                    key={kind}
                    type="button"
                    data-testid={`attempt-filter-${kind}`}
                    onClick={() => setTargetFilter(kind)}
                    className="rounded-md px-2.5 py-1 text-xs font-medium capitalize"
                    style={{
                      backgroundColor:
                        targetFilter === kind
                          ? "var(--studio-surface)"
                          : "transparent",
                      color:
                        targetFilter === kind
                          ? "var(--studio-ink)"
                          : "var(--studio-ink-muted)",
                    }}
                  >
                    {kind === "all" ? "All" : `${kind}s`}
                  </button>
                ),
              )}
            </div>

            {data.sessions.length > 1 ? (
              <select
                aria-label="Filter by practice session"
                data-testid="attempt-session-filter"
                value={sessionFilter}
                onChange={(e) => setSessionFilter(e.target.value)}
                className="rounded-lg px-2.5 py-1.5 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="all">All sessions ({data.sessions.length})</option>
                {data.sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {new Date(s.startedAt).toLocaleDateString()} ·{" "}
                    {Math.round(s.durationMinutes)}m ({s.attemptCount} takes)
                  </option>
                ))}
              </select>
            ) : null}

            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter target…"
              aria-label="Filter attempts by target name"
              data-testid="attempt-search-input"
              className="rounded-lg px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={cleanOnly}
                onChange={(e) => setCleanOnly(e.target.checked)}
                data-testid="attempt-clean-only-checkbox"
              />
              <span style={{ color: "var(--studio-ink-secondary)" }}>
                Clean passes only (≥ 85%)
              </span>
            </label>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby="recent-takes-heading"
            className="studio-table-region"
          >
            <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
              <caption className="sr-only">
                Filterable persisted drill, lesson, phrase, and song attempts
              </caption>
              <thead>
                <tr
                  style={{
                    borderBottom: "1px solid var(--studio-border)",
                    color: "var(--studio-ink-muted)",
                  }}
                >
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Target
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Tempo / Speed
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Overall
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Timing Bias / SD
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Notes
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Details
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredAttempts.slice(0, 25).map((att) => (
                  <tr
                    key={att.id}
                    data-testid={`attempt-log-row-${att.id}`}
                    style={{ borderBottom: "1px solid var(--studio-border)" }}
                  >
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold">
                        {att.target_type.toUpperCase()} · {att.targetLabel}
                      </div>
                      <div
                        className="text-[10px]"
                        style={{ color: "var(--studio-ink-muted)" }}
                      >
                        {new Date(att.created_at).toLocaleString()}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      {att.tempo} BPM · {Math.round(att.speed * 100)}%
                    </td>
                    <td
                      className="py-2.5 pr-3 font-bold"
                      style={{
                        color:
                          (att.score?.overall ?? 0) >= 85
                            ? "var(--studio-success)"
                            : (att.score?.overall ?? 0) >= 70
                              ? "var(--studio-primary-text)"
                              : "var(--studio-warning)",
                      }}
                    >
                      {att.score ? `${Math.round(att.score.overall)}/100` : "—"}
                    </td>
                    <td className="py-2.5 pr-3">
                      {att.score?.timing_offset_ms !== null &&
                      att.score?.timing_offset_ms !== undefined
                        ? `${att.score.timing_offset_ms >= 0 ? "+" : ""}${att.score.timing_offset_ms}ms / SD ${att.score.timing_sd_ms ?? 0}ms`
                        : "—"}
                    </td>
                    <td className="py-2.5 pr-3">{att.noteResultCount}</td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        data-testid={`inspect-attempt-btn-${att.id}`}
                        onClick={() => setSelectedAttempt(att)}
                        className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-sans text-xs font-medium"
                        style={{
                          backgroundColor: "var(--studio-well)",
                          border: "1px solid var(--studio-border)",
                          color: "var(--studio-ink)",
                        }}
                      >
                        {att.hasRecording ? (
                          <Volume2
                            aria-hidden="true"
                            className="h-3.5 w-3.5"
                            style={{ color: "var(--studio-accent)" }}
                          />
                        ) : (
                          <Eye
                            aria-hidden="true"
                            className="h-3.5 w-3.5"
                            style={{ color: "var(--studio-ink-muted)" }}
                          />
                        )}
                        <span>{att.hasRecording ? "Replay & Inspect" : "Inspect"}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Scoring Benchmarks Reference Table (Preserved M6 test selectors) */}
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
            Scoring benchmarks &amp; latest skill snapshots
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

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="metrics-table-heading"
          className="studio-table-region"
        >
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

      {/* Native <dialog> Take Detail Drilldown */}
      <AttemptDetailDialog
        attempt={selectedAttempt}
        onClose={() => setSelectedAttempt(null)}
      />
    </div>
  );
}
