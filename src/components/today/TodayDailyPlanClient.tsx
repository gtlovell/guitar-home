"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Circle,
  Flame,
  Music2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  Trophy,
} from "lucide-react";
import type {
  DailyPlanBlock,
  DailyPracticePlan,
  EndOfSessionSummary,
  PersistedCoachReview,
  PracticeConsistencyMetrics,
  PracticeSession,
  ReviewItemUrgency,
  WeakSpotInsight,
} from "@/core";
import { AIPracticeCoachPanel } from "@/components/coach/AIPracticeCoachPanel";

interface TodayApiResponse {
  plan: DailyPracticePlan;
  summary: EndOfSessionSummary;
  consistency: PracticeConsistencyMetrics;
  weakSpots: WeakSpotInsight[];
  activeSession: PracticeSession | null;
  reviewQueue: Array<ReviewItemUrgency & { label: string }>;
  latestCoachReview?: PersistedCoachReview | null;
}

const BLOCK_ICONS: Record<DailyPlanBlock["kind"], typeof Activity> = {
  warmup: Activity,
  repertoire: Music2,
  improv: Sparkles,
  review: CalendarClock,
};

function formatShortDueDate(dueIso: string, status: string, overdueDays: number): string {
  if (status === "overdue") {
    const days = Math.max(1, Math.round(overdueDays));
    return `Overdue ${days}d`;
  }
  if (status === "due_today") return "Due today";
  const d = new Date(dueIso);
  return `Due ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

export function TodayDailyPlanClient() {
  const [data, setData] = useState<TodayApiResponse | null>(null);
  const [savingAction, setSavingAction] = useState(false);
  const [sessionNotes, setSessionNotes] = useState("");
  const [showSummaryCard, setShowSummaryCard] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const fetchToday = useCallback(async () => {
    try {
      const res = await fetch("/api/today", { cache: "no-store" });
      if (!res.ok) return;
      const payload = (await res.json()) as TodayApiResponse;
      setData(payload);
      if (payload.summary.notes && !sessionNotes) {
        setSessionNotes(payload.summary.notes);
      }
      if (payload.summary.sessionClosed || payload.summary.scoredAttemptsToday > 0) {
        setShowSummaryCard(true);
      }
    } catch {
      // ignore transient network failure
    }
  }, [sessionNotes]);

  useEffect(() => {
    void fetchToday();
  }, [fetchToday]);

  const handleToggleBlock = async (block: DailyPlanBlock) => {
    setSavingAction(true);
    try {
      const res = await fetch("/api/today/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "toggle_block",
          blockId: block.id,
          completed: !block.completed,
        }),
      });
      if (res.ok) {
        const updated = (await res.json()) as TodayApiResponse;
        setData((prev) => ({
          ...(prev ?? updated),
          ...updated,
          weakSpots: prev?.weakSpots ?? [],
        }));
      }
    } finally {
      setSavingAction(false);
    }
  };

  const handleFinishSession = async () => {
    setSavingAction(true);
    setStatusBanner(null);
    try {
      const res = await fetch("/api/today/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "finish",
          notes: sessionNotes.trim() || null,
        }),
      });
      if (res.ok) {
        const updated = (await res.json()) as TodayApiResponse;
        setData((prev) => ({
          ...(prev ?? updated),
          ...updated,
          weakSpots: prev?.weakSpots ?? [],
        }));
        setShowSummaryCard(true);
        setStatusBanner("Session logged and review schedule saved to SQLite.");
      }
    } finally {
      setSavingAction(false);
    }
  };

  const plan = data?.plan ?? null;
  const summary = data?.summary ?? null;
  const consistency = data?.consistency ?? null;

  return (
    <div className="flex flex-col gap-7" data-testid="today-daily-plan">
      {/* Studio Command Header */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight">Today</h1>
          <p
            className="m-0 mt-1 max-w-[65ch] text-sm"
            style={{ color: "var(--studio-ink-secondary)" }}
            data-testid="today-weak-spot-summary"
          >
            {plan
              ? plan.weakSpotSummary
              : "Pick material, loop it slow, record dry DI, and review objective pitch and timing feedback."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {consistency ? (
            <div
              data-testid="today-streak-pill"
              className="inline-flex items-center gap-2 rounded-lg px-3 py-2 font-mono text-xs tabular-nums"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              <Flame
                aria-hidden="true"
                className="h-3.5 w-3.5"
                style={{ color: "var(--studio-primary-text)" }}
              />
              <span>{consistency.currentStreakDays}d streak</span>
              <span style={{ color: "var(--studio-ink-muted)" }}>·</span>
              <span style={{ color: "var(--studio-accent)" }}>
                {Math.round(consistency.weeklyMinutes)}m / 7d
              </span>
            </div>
          ) : null}

          <Link
            href="/settings"
            className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors duration-150"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Configure DI input</span>
          </Link>

          <button
            type="button"
            disabled={savingAction}
            data-testid="today-finish-session-btn"
            onClick={() => setShowSummaryCard((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <Trophy aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              {summary?.sessionClosed ? "View Session Summary" : "Session Summary"}
            </span>
          </button>
        </div>
      </header>

      {/* Daily Practice Progress & Ordered Session Queue */}
      <section aria-labelledby="today-plan-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2
              id="today-plan-heading"
              className="m-0 text-sm font-semibold"
              style={{ color: "var(--studio-ink)" }}
            >
              Today&apos;s Daily Plan
            </h2>
            {plan ? (
              <span
                data-testid="today-plan-progress-badge"
                className="rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium tabular-nums"
                style={{
                  backgroundColor:
                    plan.progressPercent === 100
                      ? "oklch(0.22 0.06 150)"
                      : "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color:
                    plan.progressPercent === 100
                      ? "var(--studio-success)"
                      : "var(--studio-accent)",
                }}
              >
                {plan.completedBlockCount}/{plan.totalBlockCount} blocks complete
              </span>
            ) : null}
            {plan?.coachAdjustment ? (
              <span
                data-testid="today-coach-plan-active-badge"
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium"
                style={{
                  backgroundColor: "oklch(0.22 0.06 45)",
                  border: "1px solid var(--studio-primary)",
                  color: "var(--studio-primary-text)",
                }}
              >
                <Sparkles aria-hidden="true" className="h-3 w-3" />
                <span>AI Coach Adjusted</span>
              </span>
            ) : null}
          </div>
          <span
            className="font-mono text-xs tabular-nums"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            {plan ? `${plan.totalPlannedMinutes} min planned` : "40 min planned"}
          </span>
        </div>

        {plan ? (
          <div className="mb-4">
            <progress
              className="studio-progress"
              max={100}
              value={plan.progressPercent}
              aria-label="Daily practice plan completion"
            />
          </div>
        ) : null}

        <ol
          data-testid="today-session-queue"
          className="m-0 grid list-none gap-3 p-0 md:grid-cols-2 lg:grid-cols-4"
        >
          {(plan?.blocks ?? []).map((block) => {
            const Icon = BLOCK_ICONS[block.kind];
            const cue = block.tempoCue;
            const cueColor =
              cue?.action === "bump_tempo"
                ? "var(--studio-success)"
                : cue?.action === "retry_80"
                  ? "var(--studio-warning)"
                  : "var(--studio-accent)";

            return (
              <li
                key={block.id}
                data-testid={`today-block-${block.kind}`}
                className="flex flex-col justify-between gap-4 rounded-xl p-4"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: `1px solid ${
                    block.completed
                      ? "oklch(0.45 0.11 150)"
                      : "var(--studio-border)"
                  }`,
                }}
              >
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={savingAction}
                      data-testid={`today-toggle-${block.id}`}
                      aria-pressed={block.completed}
                      onClick={() => void handleToggleBlock(block)}
                      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[11px] font-semibold transition-colors"
                      style={{
                        backgroundColor: block.completed
                          ? "oklch(0.22 0.06 150)"
                          : "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                        color: block.completed
                          ? "var(--studio-success)"
                          : "var(--studio-primary-text)",
                      }}
                    >
                      {block.completed ? (
                        <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                      ) : (
                        <Circle aria-hidden="true" className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {block.completed
                          ? block.completionSource === "attempt"
                            ? "Scored"
                            : "Done"
                          : `Step ${block.order}`}
                      </span>
                    </button>

                    <span
                      className="font-mono text-xs tabular-nums"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      {block.durationMinutes} min
                    </span>
                  </div>

                  {block.coachAdjusted ? (
                    <div
                      data-testid={`today-block-coach-badge-${block.kind}`}
                      className="inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums"
                      style={{
                        backgroundColor: "oklch(0.22 0.06 45)",
                        border: "1px solid var(--studio-primary)",
                        color: "var(--studio-primary-text)",
                      }}
                    >
                      <Sparkles aria-hidden="true" className="h-2.5 w-2.5" />
                      <span>{block.badgeText}</span>
                    </div>
                  ) : null}

                  <div className="flex items-start gap-2">
                    <Icon
                      aria-hidden="true"
                      className="mt-0.5 h-4 w-4 shrink-0"
                      style={{ color: "var(--studio-ink-muted)" }}
                    />
                    <div className="min-w-0">
                      <h3 className="m-0 text-sm font-semibold leading-snug">
                        {block.title}
                      </h3>
                      <div
                        className="mt-0.5 text-[11px]"
                        style={{ color: "var(--studio-accent)" }}
                      >
                        {block.subtitle}
                      </div>
                    </div>
                  </div>

                  <p
                    className="m-0 text-xs leading-relaxed"
                    style={{ color: "var(--studio-ink-secondary)" }}
                  >
                    {block.detail}
                  </p>

                  {/* Clean Tempo Progression Cue Pill */}
                  {cue ? (
                    <div
                      data-testid={`today-block-cue-${block.kind}`}
                      className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-mono text-[11px]"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                        color: cueColor,
                      }}
                    >
                      {cue.action === "bump_tempo" ? (
                        <TrendingUp aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      ) : cue.action === "retry_80" ? (
                        <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      ) : null}
                      <span>{cue.label}</span>
                    </div>
                  ) : null}
                </div>

                <Link
                  href={block.href}
                  data-testid={`today-block-cta-${block.kind}`}
                  className="inline-flex items-center gap-1.5 text-xs font-medium"
                  style={{ color: "var(--studio-primary-text)" }}
                >
                  <span>{block.ctaLabel}</span>
                  <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                </Link>
              </li>
            );
          })}
        </ol>
      </section>

      {/* Spaced-Repetition Review Queue */}
      <section
        aria-labelledby="review-queue-heading"
        data-testid="today-review-queue"
        className="flex flex-col gap-4 rounded-xl p-5"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="review-queue-heading" className="m-0 text-sm font-semibold">
              Spaced-Repetition Review Queue
            </h2>
            <p
              className="m-0 mt-0.5 text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Weak items resurface sooner (&lt; 70% → 12h–1d); clean mastery
              takes space out automatically.
            </p>
          </div>
          <span
            data-testid="today-due-count-badge"
            className="rounded-md px-2.5 py-1 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color:
                (plan?.dueReviews.length ?? 0) > 0
                  ? "var(--studio-warning)"
                  : "var(--studio-success)",
            }}
          >
            {plan ? `${plan.dueReviews.length} due now` : "0 due now"} ·{" "}
            {plan ? `${plan.upcomingReviews.length} scheduled` : "0 scheduled"}
          </span>
        </div>

        {plan &&
        plan.dueReviews.length === 0 &&
        plan.upcomingReviews.length === 0 ? (
          <div
            data-testid="today-review-empty"
            className="rounded-lg px-4 py-5 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px dashed var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            No review items scheduled yet. Complete any scored drill, lesson
            loop, or phrase take and Guitar Home will automatically schedule its
            next review interval.
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {[...(plan?.dueReviews ?? []), ...(plan?.upcomingReviews ?? [])].map(
              (entry) => {
                const isRetry = entry.tempoCue.action === "retry_80";
                const isBump = entry.tempoCue.action === "bump_tempo";
                const dueColor =
                  entry.status === "overdue"
                    ? "var(--studio-danger)"
                    : entry.status === "due_today"
                      ? "var(--studio-warning)"
                      : "var(--studio-ink-muted)";

                return (
                  <div
                    key={entry.reviewItem.id}
                    data-testid={`review-item-row-${entry.reviewItem.target_id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-3.5 py-3"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold">
                          {entry.label}
                        </span>
                        <span
                          className="rounded-full px-2 py-0.5 font-mono text-[10px] font-medium"
                          style={{
                            backgroundColor: "var(--studio-surface)",
                            color: dueColor,
                          }}
                        >
                          {formatShortDueDate(
                            entry.reviewItem.due_at,
                            entry.status,
                            entry.overdueDays,
                          )}
                        </span>
                        {entry.completedToday ? (
                          <span
                            className="rounded-full px-2 py-0.5 font-mono text-[10px] font-medium"
                            style={{
                              backgroundColor: "oklch(0.22 0.06 150)",
                              color: "var(--studio-success)",
                            }}
                          >
                            Reviewed today
                          </span>
                        ) : null}
                      </div>

                      <div
                        className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums"
                        style={{ color: "var(--studio-ink-muted)" }}
                      >
                        <span>
                          Last score:{" "}
                          <strong style={{ color: "var(--studio-ink)" }}>
                            {entry.reviewItem.last_score !== null
                              ? `${Math.round(entry.reviewItem.last_score)}/100`
                              : "—"}
                          </strong>
                        </span>
                        <span>Interval: {entry.intervalLabel}</span>
                        <span>Ease: {entry.reviewItem.ease.toFixed(2)}</span>
                        <span
                          style={{
                            color: isBump
                              ? "var(--studio-success)"
                              : isRetry
                                ? "var(--studio-warning)"
                                : "var(--studio-accent)",
                          }}
                        >
                          {entry.tempoCue.label}
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {isRetry ? (
                        <Link
                          href={entry.retry80Href}
                          data-testid={`review-retry-80-${entry.reviewItem.target_id}`}
                          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold"
                          style={{
                            backgroundColor: "oklch(0.24 0.06 78)",
                            border: "1px solid var(--studio-warning)",
                            color: "var(--studio-warning)",
                          }}
                        >
                          <RotateCcw aria-hidden="true" className="h-3 w-3" />
                          <span>Retry at 80%</span>
                        </Link>
                      ) : null}

                      <Link
                        href={entry.href}
                        className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium"
                        style={{
                          backgroundColor: "var(--studio-surface)",
                          border: "1px solid var(--studio-border)",
                          color: "var(--studio-primary-text)",
                        }}
                      >
                        <span>{isBump ? entry.tempoCue.label : "Practice"}</span>
                        <ArrowRight aria-hidden="true" className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>
                );
              },
            )}
          </div>
        )}
      </section>

      {/* Measured AI Practice Coach (M13 / LOV-290) */}
      <AIPracticeCoachPanel
        compact
        onPlanUpdated={({ plan: nextPlan, summary: nextSummary, coachReview }) => {
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  plan: nextPlan,
                  summary: nextSummary,
                  latestCoachReview: coachReview,
                }
              : prev,
          );
        }}
      />

      {/* End-of-Session Summary Card */}
      {showSummaryCard && summary ? (
        <section
          aria-labelledby="session-summary-heading"
          data-testid="today-session-summary-card"
          className="flex flex-col gap-4 rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border-strong)",
          }}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Trophy
                  aria-hidden="true"
                  className="h-4 w-4"
                  style={{ color: "var(--studio-primary-text)" }}
                />
                <h2
                  id="session-summary-heading"
                  className="m-0 text-sm font-semibold"
                >
                  End-of-Session Summary ({summary.date})
                </h2>
                {summary.sessionClosed ? (
                  <span
                    data-testid="session-closed-badge"
                    className="rounded-full px-2 py-0.5 font-mono text-[10px] font-medium"
                    style={{
                      backgroundColor: "oklch(0.22 0.06 150)",
                      color: "var(--studio-success)",
                    }}
                  >
                    Logged
                  </span>
                ) : null}
              </div>
              <p
                className="m-0 mt-1 text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Total minutes practiced, key wins from today&apos;s takes, and
                your updated spaced-repetition review schedule.
              </p>
            </div>

            <Link
              href="/progress"
              className="inline-flex items-center gap-1 text-xs font-medium"
              style={{ color: "var(--studio-accent)" }}
            >
              <span>Full Progress Dashboard</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </div>

          {statusBanner ? (
            <div
              role="status"
              data-testid="session-summary-status"
              className="rounded-lg px-3 py-2 text-xs font-medium"
              style={{
                backgroundColor: "oklch(0.20 0.05 150)",
                border: "1px solid var(--studio-success)",
                color: "var(--studio-success)",
              }}
            >
              {statusBanner}
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-4">
            <div
              className="rounded-lg p-3"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Minutes Today
              </div>
              <div
                data-testid="summary-minutes-today"
                className="mt-1 font-mono text-lg font-bold tabular-nums"
              >
                {Math.round(summary.totalMinutesToday)} min
              </div>
            </div>

            <div
              className="rounded-lg p-3"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Scored Takes Today
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums">
                {summary.scoredAttemptsToday}
              </div>
            </div>

            <div
              className="rounded-lg p-3"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Clean Passes (≥ 85%)
              </div>
              <div
                className="mt-1 font-mono text-lg font-bold tabular-nums"
                style={{ color: "var(--studio-success)" }}
              >
                {summary.cleanPassesToday}
              </div>
            </div>

            <div
              className="rounded-lg p-3"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Avg Score Today
              </div>
              <div
                className="mt-1 font-mono text-lg font-bold tabular-nums"
                style={{ color: "var(--studio-primary-text)" }}
              >
                {summary.averageScoreToday !== null
                  ? `${Math.round(summary.averageScoreToday)}/100`
                  : "—"}
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Key Wins */}
            <div
              className="rounded-lg p-3.5"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <h3 className="m-0 mb-2 text-xs font-semibold">Key Wins</h3>
              <ul
                data-testid="summary-key-wins"
                className="m-0 flex list-disc flex-col gap-1.5 pl-4 text-xs"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                {summary.keyWins.map((win) => (
                  <li key={win}>{win}</li>
                ))}
              </ul>
            </div>

            {/* Updated Review Schedule */}
            <div
              className="rounded-lg p-3.5"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <h3 className="m-0 mb-2 text-xs font-semibold">
                Updated Review Schedule
              </h3>
              {summary.updatedSchedule.length === 0 ? (
                <p
                  className="m-0 text-xs"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Complete a scored take to populate your next review intervals.
                </p>
              ) : (
                <ul
                  data-testid="summary-updated-schedule"
                  className="m-0 flex list-none flex-col gap-1.5 p-0 font-mono text-[11px] tabular-nums"
                >
                  {summary.updatedSchedule.slice(0, 5).map((row) => (
                    <li
                      key={row.id}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="truncate">{row.label}</span>
                      <span
                        className="shrink-0"
                        style={{ color: "var(--studio-accent)" }}
                      >
                        {row.intervalLabel} ·{" "}
                        {new Date(row.dueAt).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Session Notes & Complete Button */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label
                htmlFor="today-session-notes"
                className="mb-1 block text-xs font-medium"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Session notes (optional)
              </label>
              <input
                id="today-session-notes"
                type="text"
                value={sessionNotes}
                onChange={(e) => setSessionNotes(e.target.value)}
                placeholder="e.g. Whole-step bends locked in after slowing to 80%"
                data-testid="today-session-notes-input"
                className="w-full rounded-lg px-3 py-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>

            <button
              type="button"
              disabled={savingAction}
              data-testid="today-complete-session-btn"
              onClick={() => void handleFinishSession()}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Complete &amp; Log Session</span>
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
