"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  BrainCircuit,
  CheckCircle2,
  Coins,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
} from "lucide-react";
import {
  formatUsdCost,
  type AIJobCostEstimate,
  type AIProviderSettings,
  type CoachPlanAdjustment,
  type CoachSessionTelemetry,
  type DailyPracticePlan,
  type EndOfSessionSummary,
  type PersistedCoachReview,
  type SessionLogSummary,
} from "@/core";

interface CoachGetResponse {
  latestReview: PersistedCoachReview | null;
  history: PersistedCoachReview[];
  telemetry: CoachSessionTelemetry;
  costEstimate: AIJobCostEstimate;
  providerSettings: AIProviderSettings;
  providerConfigured: boolean;
}

interface CoachPostResponse {
  coachReview: PersistedCoachReview;
  telemetry: CoachSessionTelemetry;
  plan: DailyPracticePlan;
  summary: EndOfSessionSummary;
  history: PersistedCoachReview[];
  costEstimate: AIJobCostEstimate;
}

interface CoachPatchResponse {
  coachReview: PersistedCoachReview;
  plan: DailyPracticePlan;
  summary: EndOfSessionSummary;
  history: PersistedCoachReview[];
}

export interface AIPracticeCoachPanelProps {
  /** Optional session list to allow switching which session to review (e.g. on /progress). */
  sessions?: readonly SessionLogSummary[];
  /** Optional initial session ID to target. */
  defaultSessionId?: string | null;
  /** Called whenever generating or toggling a Coach Review updates Today's Daily Plan. */
  onPlanUpdated?: (update: {
    plan: DailyPracticePlan;
    summary: EndOfSessionSummary;
    coachReview: PersistedCoachReview;
  }) => void;
  /** Compact mode slightly tightens spacing when embedded inside Today. */
  compact?: boolean;
}

function buildAdjustmentHref(adj: CoachPlanAdjustment): string {
  const params = new URLSearchParams();
  if (adj.targetTempoBpm !== null && adj.targetTempoBpm !== undefined) {
    params.set("tempo", String(Math.round(adj.targetTempoBpm)));
  }
  if (
    adj.targetSpeedPercent !== null &&
    adj.targetSpeedPercent !== undefined &&
    adj.targetSpeedPercent < 100
  ) {
    params.set("speed", String(Math.round(adj.targetSpeedPercent)));
  }
  const qs = params.toString();

  if (adj.drillType === "call_response") {
    return qs ? `/improv?mode=call-response&${qs}` : "/improv?mode=call-response";
  }
  if (adj.drillType === "ear") {
    return qs ? `/improv?mode=ear&${qs}` : "/improv?mode=ear";
  }
  if (adj.drillType) {
    return qs ? `/drills?tab=${adj.drillType}&${qs}` : `/drills?tab=${adj.drillType}`;
  }
  if (adj.targetType === "phrase") return qs ? `/improv?${qs}` : "/improv";
  if (adj.targetType === "lesson" || adj.targetType === "song") {
    return qs ? `/songs?${qs}` : "/songs";
  }
  return "/drills";
}

function formatSourceLabel(source: string): string {
  switch (source) {
    case "attempt_score":
      return "AttemptScore";
    case "note_result":
      return "NoteResult";
    case "skill_snapshot":
      return "SkillSnapshot";
    case "clean_tempo_ceiling":
      return "TempoCeiling";
    case "practice_session":
      return "PracticeSession";
    default:
      return source;
  }
}

export function AIPracticeCoachPanel({
  sessions,
  defaultSessionId = null,
  onPlanUpdated,
  compact = false,
}: AIPracticeCoachPanelProps) {
  const [selectedSessionId, setSelectedSessionId] = useState<string>(
    defaultSessionId ?? "latest",
  );
  const [review, setReview] = useState<PersistedCoachReview | null>(null);
  const [history, setHistory] = useState<PersistedCoachReview[]>([]);
  const [telemetry, setTelemetry] = useState<CoachSessionTelemetry | null>(null);
  const [costEstimate, setCostEstimate] = useState<AIJobCostEstimate | null>(null);
  const [providerSettings, setProviderSettings] =
    useState<AIProviderSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [togglingApply, setTogglingApply] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadCoachState = useCallback(async (sessionKey: string) => {
    setLoading(true);
    try {
      const qs =
        sessionKey && sessionKey !== "latest"
          ? `?sessionId=${encodeURIComponent(sessionKey)}`
          : "";
      const res = await fetch(`/api/ai/coach${qs}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as CoachGetResponse;
      setTelemetry(data.telemetry);
      setCostEstimate(data.costEstimate);
      setProviderSettings(data.providerSettings);
      setHistory(data.history);

      if (sessionKey && sessionKey !== "latest") {
        const matching =
          data.history.find((h) => h.sessionId === sessionKey) ??
          data.latestReview;
        setReview(matching);
      } else {
        setReview(data.latestReview);
      }
    } catch {
      // Ignore transient network errors on initial hydration
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCoachState(selectedSessionId);
  }, [loadCoachState, selectedSessionId]);

  const handleGenerateReview = async () => {
    setGenerating(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/ai/coach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId:
            selectedSessionId !== "latest" ? selectedSessionId : undefined,
          applyToTodayPlan: true,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Failed to generate AI Practice Coach review");
      }
      const data = (await res.json()) as CoachPostResponse;
      setReview(data.coachReview);
      setTelemetry(data.telemetry);
      setHistory(data.history);
      setCostEstimate(data.costEstimate);
      setStatusMessage(
        `Coach review generated (${data.coachReview.validation.verifiedCitationCount} verified metric citations) and fed into Today's plan.`,
      );
      onPlanUpdated?.({
        plan: data.plan,
        summary: data.summary,
        coachReview: data.coachReview,
      });
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not run AI Practice Coach",
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleToggleApplyPlan = async () => {
    if (!review) return;
    setTogglingApply(true);
    setErrorMessage(null);
    try {
      const nextApplied = !review.appliedToTodayPlan;
      const res = await fetch("/api/ai/coach", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reviewId: review.id,
          appliedToTodayPlan: nextApplied,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Failed to update Today's plan");
      }
      const data = (await res.json()) as CoachPatchResponse;
      setReview(data.coachReview);
      setHistory(data.history);
      setStatusMessage(
        nextApplied
          ? "Coach recommendations applied to Today's Daily Plan."
          : "Coach plan override paused — Today's plan reverted to default weak-spot rules.",
      );
      onPlanUpdated?.({
        plan: data.plan,
        summary: data.summary,
        coachReview: data.coachReview,
      });
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not update coach plan state",
      );
    } finally {
      setTogglingApply(false);
    }
  };

  const activeProviderLabel = providerSettings
    ? `${providerSettings.provider.toUpperCase()} · ${providerSettings.model}`
    : "AI Provider";

  return (
    <section
      aria-labelledby="ai-coach-heading"
      data-testid="ai-practice-coach-panel"
      className={`flex flex-col gap-4 rounded-xl ${compact ? "p-4 sm:p-5" : "p-5"}`}
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <BrainCircuit
              aria-hidden="true"
              className="h-4 w-4 shrink-0"
              style={{ color: "var(--studio-primary-text)" }}
            />
            <h2 id="ai-coach-heading" className="m-0 text-sm font-semibold">
              Measured AI Practice Coach
            </h2>
            <span
              data-testid="coach-provider-badge"
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-accent)",
              }}
            >
              <ShieldCheck aria-hidden="true" className="h-3 w-3" />
              <span>{activeProviderLabel}</span>
            </span>
            {costEstimate ? (
              <span
                data-testid="coach-cost-estimate"
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] tabular-nums"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-secondary)",
                }}
              >
                <Coins aria-hidden="true" className="h-3 w-3" />
                <span>Est. {formatUsdCost(costEstimate.estimatedCostUsd)}</span>
              </span>
            ) : null}
          </div>
          <p
            className="m-0 mt-1 text-xs leading-relaxed"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Reviews verified <code className="font-mono">AttemptScore</code>,{" "}
            <code className="font-mono">NoteResult</code>,{" "}
            <code className="font-mono">SkillSnapshot</code>, and clean tempo
            ceilings — every numeric claim is citation-validated against stored
            SQLite telemetry.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {sessions && sessions.length > 1 ? (
            <select
              aria-label="Select practice session to review"
              data-testid="coach-session-selector"
              value={selectedSessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              className="rounded-lg px-2.5 py-1.5 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              <option value="latest">Latest scored session</option>
              {sessions.slice(0, 12).map((s) => (
                <option key={s.id} value={s.id}>
                  {new Date(s.startedAt).toLocaleDateString()} · {s.attemptCount}{" "}
                  takes
                  {s.averageScore !== null ? ` (${Math.round(s.averageScore)}/100)` : ""}
                </option>
              ))}
            </select>
          ) : null}

          <button
            type="button"
            disabled={generating || loading}
            data-testid="generate-coach-review-btn"
            onClick={() => void handleGenerateReview()}
            className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
              opacity: generating ? 0.75 : 1,
            }}
          >
            {generating ? (
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            )}
            <span>
              {generating
                ? "Analyzing telemetry…"
                : review
                  ? "Refresh Coach Review"
                  : "Generate Coach Review"}
            </span>
          </button>
        </div>
      </div>

      {/* Live Status / Error Feedback */}
      {statusMessage ? (
        <div
          role="status"
          data-testid="coach-status-banner"
          className="rounded-lg px-3 py-2 text-xs font-medium"
          style={{
            backgroundColor: "oklch(0.20 0.05 150)",
            border: "1px solid var(--studio-success)",
            color: "var(--studio-success)",
          }}
        >
          {statusMessage}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          data-testid="coach-error-banner"
          className="rounded-lg px-3 py-2 text-xs font-medium"
          style={{
            backgroundColor: "oklch(0.22 0.07 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-danger)",
          }}
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Pre-generation Telemetry Snapshot Preview */}
      {!review ? (
        <div
          data-testid="coach-empty-state"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3.5"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px dashed var(--studio-border)",
          }}
        >
          <div className="text-xs" style={{ color: "var(--studio-ink-secondary)" }}>
            {telemetry?.hasMeasuredData ? (
              <>
                Ready to review{" "}
                <strong style={{ color: "var(--studio-ink)" }}>
                  {telemetry.sessionOverview.scoredAttemptCount} scored take
                  {telemetry.sessionOverview.scoredAttemptCount === 1 ? "" : "s"}
                </strong>{" "}
                and{" "}
                <strong style={{ color: "var(--studio-ink)" }}>
                  {telemetry.metricsCatalog.length} verified studio metrics
                </strong>{" "}
                from {telemetry.sessionDate}.
              </>
            ) : (
              "Record a scored technique drill or lesson take, then generate a metric-backed coaching summary and next-session plan."
            )}
          </div>
          <Link
            href="/settings"
            className="text-xs font-medium"
            style={{ color: "var(--studio-accent)" }}
          >
            Configure AI Provider →
          </Link>
        </div>
      ) : (
        <div className="flex flex-col gap-4" data-testid="coach-review-body">
          {/* Headline, Summary & Validation/Usage Meta */}
          <div
            className="flex flex-col gap-2.5 rounded-lg p-4"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3
                data-testid="coach-review-headline"
                className="m-0 text-sm font-semibold"
              >
                {review.review.headline}
              </h3>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-testid="coach-validation-badge"
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums"
                  style={{
                    backgroundColor: "oklch(0.22 0.06 150)",
                    color: "var(--studio-success)",
                  }}
                >
                  <ShieldCheck aria-hidden="true" className="h-3 w-3" />
                  <span>
                    {review.validation.verifiedCitationCount} verified citation
                    {review.validation.verifiedCitationCount === 1 ? "" : "s"}
                    {review.validation.rejectedClaims.length > 0
                      ? ` · ${review.validation.rejectedClaims.length} stripped`
                      : " · 0 unbacked"}
                  </span>
                </span>

                <span
                  data-testid="coach-usage-badge"
                  className="rounded-full px-2 py-0.5 font-mono text-[10px] tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink-secondary)",
                  }}
                >
                  {review.provider.toUpperCase()} ({review.model}) ·{" "}
                  {review.usage.inputTokens}/{review.usage.outputTokens} tok ·{" "}
                  Logged {formatUsdCost(review.usage.costEstimateUsd)}
                </span>
              </div>
            </div>

            <p
              data-testid="coach-review-summary"
              className="m-0 text-xs leading-relaxed"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              {review.review.summary}
            </p>
          </div>

          {/* Improvements & Top 1-2 Bottlenecks */}
          <div className="grid gap-3 lg:grid-cols-2">
            {/* What Improved */}
            <div
              className="flex flex-col gap-2.5 rounded-lg p-3.5"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div className="flex items-center gap-1.5">
                <TrendingUp
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  style={{ color: "var(--studio-success)" }}
                />
                <h3 className="m-0 text-xs font-semibold">What Improved</h3>
              </div>

              {review.review.improvements.length === 0 ? (
                <p
                  className="m-0 text-xs"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Complete additional sessions to track multi-session skill
                  gains.
                </p>
              ) : (
                <ul
                  data-testid="coach-improvements-list"
                  className="m-0 flex list-none flex-col gap-2.5 p-0"
                >
                  {review.review.improvements.map((item, idx) => (
                    <li
                      key={`${item.title}-${idx}`}
                      className="rounded-md p-2.5"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        border: "1px solid var(--studio-border)",
                      }}
                    >
                      <div className="text-xs font-semibold">{item.title}</div>
                      <p
                        className="m-0 mt-1 text-xs leading-relaxed"
                        style={{ color: "var(--studio-ink-secondary)" }}
                      >
                        {item.detail}
                      </p>
                      {item.citations.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {item.citations.map((cit, cIdx) => (
                            <span
                              key={`${cit.metricId}-${cIdx}`}
                              className="rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                              style={{
                                backgroundColor: "var(--studio-well)",
                                border: "1px solid var(--studio-border)",
                                color: "var(--studio-success)",
                              }}
                              title={`Verified metric: ${cit.metricId}`}
                            >
                              {cit.quote}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Top 1-2 Technical Bottlenecks */}
            <div
              className="flex flex-col gap-2.5 rounded-lg p-3.5"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div className="flex items-center gap-1.5">
                <AlertTriangle
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  style={{ color: "var(--studio-warning)" }}
                />
                <h3 className="m-0 text-xs font-semibold">
                  Top Technical Bottlenecks (Max 2)
                </h3>
              </div>

              {review.review.bottlenecks.length === 0 ? (
                <p
                  className="m-0 text-xs"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  No major technical bottlenecks flagged in this session.
                </p>
              ) : (
                <ul
                  data-testid="coach-bottlenecks-list"
                  className="m-0 flex list-none flex-col gap-2.5 p-0"
                >
                  {review.review.bottlenecks.map((item, idx) => (
                    <li
                      key={`${item.skill}-${idx}`}
                      data-testid={`coach-bottleneck-${item.skill}`}
                      className="rounded-md p-2.5"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        border: "1px solid var(--studio-border)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">
                          {item.title}
                        </span>
                        <span
                          className="rounded-full px-2 py-0.5 font-mono text-[10px] uppercase"
                          style={{
                            backgroundColor: "oklch(0.24 0.06 78)",
                            color: "var(--studio-warning)",
                          }}
                        >
                          {item.skill}
                        </span>
                      </div>
                      <p
                        className="m-0 mt-1 text-xs leading-relaxed"
                        style={{ color: "var(--studio-ink-secondary)" }}
                      >
                        {item.detail}
                      </p>
                      {item.citations.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {item.citations.map((cit, cIdx) => (
                            <span
                              key={`${cit.metricId}-${cIdx}`}
                              className="rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                              style={{
                                backgroundColor: "var(--studio-well)",
                                border: "1px solid var(--studio-border)",
                                color: "var(--studio-warning)",
                              }}
                              title={`Verified metric: ${cit.metricId}`}
                            >
                              {cit.quote}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Concrete Next-Session Plan Adjustments (Fed into Today's Plan) */}
          <div
            className="flex flex-col gap-3 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Target
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  style={{ color: "var(--studio-primary-text)" }}
                />
                <h3 className="m-0 text-xs font-semibold">
                  Next-Session Plan Adjustments
                </h3>
                {review.appliedToTodayPlan ? (
                  <span
                    data-testid="coach-applied-badge"
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-medium"
                    style={{
                      backgroundColor: "oklch(0.22 0.06 150)",
                      color: "var(--studio-success)",
                    }}
                  >
                    <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                    <span>Active in Today&apos;s Plan</span>
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                disabled={togglingApply}
                data-testid="coach-toggle-apply-plan-btn"
                onClick={() => void handleToggleApplyPlan()}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: review.appliedToTodayPlan
                    ? "var(--studio-ink-secondary)"
                    : "var(--studio-primary-text)",
                }}
              >
                {review.appliedToTodayPlan
                  ? "Pause Today Override"
                  : "Apply to Today's Plan"}
              </button>
            </div>

            <div
              data-testid="coach-next-plan-list"
              className="grid gap-2.5 md:grid-cols-2"
            >
              {review.review.nextSessionPlan.map((adj) => (
                <div
                  key={adj.id}
                  data-testid={`coach-plan-item-${adj.blockKind}`}
                  className="flex flex-col justify-between gap-2.5 rounded-md p-3"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] uppercase"
                        style={{
                          backgroundColor: "var(--studio-well)",
                          color: "var(--studio-accent)",
                        }}
                      >
                        {adj.blockKind}
                      </span>
                      <span
                        className="font-mono text-[11px] tabular-nums"
                        style={{ color: "var(--studio-primary-text)" }}
                      >
                        {adj.targetTempoBpm ? `${Math.round(adj.targetTempoBpm)} BPM` : ""}
                        {adj.targetTempoBpm && adj.targetSpeedPercent ? " · " : ""}
                        {adj.targetSpeedPercent ? `${Math.round(adj.targetSpeedPercent)}%` : ""}
                        {(adj.targetTempoBpm || adj.targetSpeedPercent) ? " · " : ""}
                        {adj.durationMinutes} min
                      </span>
                    </div>
                    <div className="mt-1.5 text-xs font-semibold">
                      {adj.title}
                    </div>
                    <p
                      className="m-0 mt-1 text-xs leading-relaxed"
                      style={{ color: "var(--studio-ink-secondary)" }}
                    >
                      {adj.rationale}
                    </p>
                  </div>

                  <Link
                    href={buildAdjustmentHref(adj)}
                    className="inline-flex items-center gap-1 text-xs font-medium"
                    style={{ color: "var(--studio-primary-text)" }}
                  >
                    <span>Launch recommended block</span>
                    <ArrowRight aria-hidden="true" className="h-3 w-3" />
                  </Link>
                </div>
              ))}
            </div>
          </div>

          {/* Native <details> Expandable Verified Telemetry Audit Table */}
          <details
            className="studio-disclosure rounded-lg px-3.5 py-2.5"
            data-testid="coach-cited-metrics-details"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <summary
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              <span>
                Inspect verified telemetry citations ({review.citedMetrics.length}{" "}
                stored metrics cited)
              </span>
            </summary>

            <div className="mt-3">
              {review.citedMetrics.length === 0 ? (
                <p
                  className="m-0 text-xs"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  No stored metrics were cited for this review.
                </p>
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Verified telemetry citations"
                  className="studio-table-region"
                >
                  <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                    <thead>
                      <tr
                        style={{
                          borderBottom: "1px solid var(--studio-border)",
                          color: "var(--studio-ink-muted)",
                        }}
                      >
                        <th scope="col" className="py-1.5 pr-3 font-medium">
                          Metric ID
                        </th>
                        <th scope="col" className="py-1.5 pr-3 font-medium">
                          Measured Value
                        </th>
                        <th scope="col" className="py-1.5 pr-3 font-medium">
                          SQLite Source
                        </th>
                        <th scope="col" className="py-1.5 font-medium">
                          Record IDs
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {review.citedMetrics.map((m) => (
                        <tr
                          key={m.metricId}
                          data-testid={`coach-cited-metric-${m.metricId}`}
                          style={{
                            borderBottom: "1px solid var(--studio-border)",
                          }}
                        >
                          <td className="py-1.5 pr-3">{m.metricId}</td>
                          <td
                            className="py-1.5 pr-3 font-semibold"
                            style={{ color: "var(--studio-accent)" }}
                          >
                            {m.formatted}
                          </td>
                          <td className="py-1.5 pr-3">
                            {formatSourceLabel(m.source)}
                          </td>
                          <td
                            className="py-1.5"
                            style={{ color: "var(--studio-ink-muted)" }}
                          >
                            {m.sourceIds.slice(0, 3).join(", ")}
                            {m.sourceIds.length > 3
                              ? ` +${m.sourceIds.length - 3}`
                              : ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {history.length > 1 ? (
                <div
                  className="mt-3 text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  {history.length} persisted coach reviews stored across sessions.
                </div>
              ) : null}
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
