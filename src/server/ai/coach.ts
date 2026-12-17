import crypto from "node:crypto";
import {
  AICoachRawOutputSchema,
  PersistedCoachReviewSchema,
  buildCoachSessionTelemetry,
  formatAIFeatureKey,
  synthesizeDeterministicCoachOutput,
  validateAndSanitizeCoachOutput,
  type AIProviderSettings,
  type AIUsage,
  type ApprovedAIProvider,
  type CoachSessionTelemetry,
  type PersistedCoachReview,
} from "@/core";
import { loadStudioProgressSnapshot } from "@/server/storage/progress-data";
import type { ServerStorageContext } from "@/server/storage/sqlite-adapter";
import type { AIProvider } from "./provider";
import { executeStructuredAI } from "./service";

export function buildCoachPrompts(telemetry: CoachSessionTelemetry): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt = [
    "You are the Guitar Home Measured AI Practice Coach for an intermediate-to-advanced electric guitarist (instrumental funk, rock, jazz-fusion, smooth jazz).",
    "Review the verified session telemetry JSON and return STRICT JSON matching the requested schema.",
    "STRICT ANTI-HALLUCINATION RULES:",
    "1. NEVER invent, guess, or extrapolate any numeric measurement. Every number (cents, ms, BPM, %, /100, min, passes) MUST come directly from `metricsCatalog`.",
    "2. Every item in `improvements`, `bottlenecks`, and `nextSessionPlan` MUST cite one or more exact `metricId` entries from `metricsCatalog` with matching `claimedValue` and concise `quote`.",
    "3. Keep `bottlenecks` to the top 1–2 highest-impact technical bottlenecks only.",
    "4. Respect directional signs accurately: negative cents = flat, positive cents = sharp, negative ms = early/rushing, positive ms = late/dragging.",
    "5. Keep `nextSessionPlan` concrete (1–3 blocks) with actionable drill types (`bend`, `vibrato`, `legato`, `timing`, `rhythm`, `chord_vocabulary`, `call_response`, `ear`) and tempo/speed targets anchored to `tempoCeilings` or 80% retry / +5 BPM bump rules.",
    "6. Return valid JSON ONLY with keys: headline, summary, improvements, bottlenecks, nextSessionPlan.",
  ].join("\n");

  const payload = {
    sessionId: telemetry.sessionId,
    sessionDate: telemetry.sessionDate,
    hasMeasuredData: telemetry.hasMeasuredData,
    sessionOverview: telemetry.sessionOverview,
    noteAggregates: telemetry.noteAggregates,
    skillDeltas: telemetry.skillDeltas,
    tempoCeilings: telemetry.tempoCeilings,
    sessionTargets: telemetry.sessionTargets,
    metricsCatalog: telemetry.metricsCatalog,
  };

  const userPrompt = [
    "Generate a concise post-session coaching review strictly grounded in the verified studio telemetry below.",
    "JSON output schema:",
    `{
  "headline": "string (1 concise sentence)",
  "summary": "string (2-4 concise sentences citing only verified numbers)",
  "improvements": [{ "title": "string", "detail": "string", "citations": [{ "metricId": "string", "claimedValue": 0, "quote": "string" }] }],
  "bottlenecks": [{ "skill": "pitch|bends|vibrato|timing|legato|harmony|rhythm", "drillType": "bend|vibrato|legato|timing|rhythm|chord_vocabulary|call_response|ear", "title": "string", "detail": "string", "citations": [{ "metricId": "string", "claimedValue": 0, "quote": "string" }] }],
  "nextSessionPlan": [{ "id": "string", "blockKind": "warmup|repertoire|improv|review", "title": "string", "drillType": "bend|vibrato|legato|timing|rhythm|chord_vocabulary|call_response|ear", "targetType": "drill|lesson|phrase|song", "targetId": "optional string", "targetTempoBpm": 100, "targetSpeedPercent": 80, "durationMinutes": 10, "rationale": "string", "citations": [{ "metricId": "string", "claimedValue": 0, "quote": "string" }] }]
}`,
    "",
    "VERIFIED_SESSION_TELEMETRY_JSON:",
    JSON.stringify(payload),
  ].join("\n");

  return { systemPrompt, userPrompt };
}

export interface GenerateSessionCoachReviewOptions {
  sessionId?: string | null;
  providerOverride?: ApprovedAIProvider;
  modelOverride?: string;
  applyToTodayPlan?: boolean;
  validationMode?: "strip" | "reject";
  nowIso?: string;
  /** Optional explicit AIProvider instance for deterministic unit tests */
  providerInstance?: AIProvider;
  /** Optional explicit settings override for unit tests */
  settingsOverride?: AIProviderSettings;
}

export interface GenerateSessionCoachReviewResult {
  coachReview: PersistedCoachReview;
  telemetry: CoachSessionTelemetry;
  usageRecord: AIUsage;
}

/**
 * Generates a post-session AI Practice Coach review grounded strictly in SQLite telemetry,
 * validates every numeric citation against the session's measured metrics, logs token/USD
 * usage to `ai_usage`, and persists the coach review + Today plan adjustments into SQLite.
 */
export async function generateSessionCoachReview(
  ctx: ServerStorageContext,
  options: GenerateSessionCoachReviewOptions = {},
): Promise<GenerateSessionCoachReviewResult> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const applyToTodayPlan = options.applyToTodayPlan ?? true;

  const snapshot = loadStudioProgressSnapshot(ctx.repository, nowIso);
  const telemetry = buildCoachSessionTelemetry({
    sessions: snapshot.sessions,
    attempts: snapshot.analyticsRecords,
    skillSnapshots: snapshot.skillSnapshots,
    sessionId: options.sessionId ?? null,
    nowIso,
  });

  const { systemPrompt, userPrompt } = buildCoachPrompts(telemetry);
  const featureKey = formatAIFeatureKey(
    "coach",
    telemetry.sessionId ?? telemetry.sessionDate,
  );

  const aiResult = await executeStructuredAI(ctx, {
    feature: featureKey,
    systemPrompt,
    userPrompt,
    schema: AICoachRawOutputSchema,
    temperature: 0.2,
    maxOutputTokens: 1200,
    providerOverride: options.providerOverride,
    modelOverride: options.modelOverride,
    providerInstance: options.providerInstance,
    settingsOverride: options.settingsOverride,
    simulationFallback: () => synthesizeDeterministicCoachOutput(telemetry),
  });

  const validated = validateAndSanitizeCoachOutput(aiResult.data, telemetry, {
    mode: options.validationMode ?? "strip",
  });

  const reviewId = `coach-${crypto.randomUUID().slice(0, 10)}`;

  // Persist into PracticeSession.plan_json inside SQLite
  let persistedSessionId = telemetry.sessionId;
  const coachReview: PersistedCoachReview = PersistedCoachReviewSchema.parse({
    id: reviewId,
    sessionId: persistedSessionId,
    sessionDate: telemetry.sessionDate,
    generatedAt: nowIso,
    appliedToTodayPlan: applyToTodayPlan,
    provider: aiResult.provider,
    model: aiResult.model,
    executionMode: aiResult.executionMode,
    usage: {
      id: aiResult.usageRecord.id,
      inputTokens: aiResult.usageRecord.input_tokens,
      outputTokens: aiResult.usageRecord.output_tokens,
      costEstimateUsd: aiResult.usageRecord.cost_estimate,
    },
    review: validated.review,
    citedMetrics: validated.citedMetrics,
    validation: validated.validation,
  });

  ctx.adapter.transaction(() => {
    const allSessions = ctx.repository.practiceSessions.list();

    // If applying to Today's plan, deactivate older sessions' appliedToTodayPlan flag
    if (applyToTodayPlan) {
      for (const s of allSessions) {
        const rawCoach = s.plan_json?.coachReview;
        if (!rawCoach) continue;
        const parsedOld = PersistedCoachReviewSchema.safeParse(rawCoach);
        if (parsedOld.success && parsedOld.data.appliedToTodayPlan) {
          ctx.repository.practiceSessions.update({
            ...s,
            plan_json: {
              ...s.plan_json,
              coachReview: {
                ...parsedOld.data,
                appliedToTodayPlan: false,
              },
            },
          });
        }
      }
    }

    let targetSession = persistedSessionId
      ? ctx.repository.practiceSessions.getById(persistedSessionId)
      : null;

    if (!targetSession) {
      targetSession = allSessions[0] ?? null;
    }

    if (!targetSession) {
      persistedSessionId = `session-${crypto.randomUUID()}`;
      coachReview.sessionId = persistedSessionId;
      ctx.repository.practiceSessions.create({
        id: persistedSessionId,
        started_at: nowIso,
        ended_at: null,
        plan_json: {
          source: "m13-ai-coach",
          completedBlockIds: [],
          coachReview,
        },
        notes: null,
      });
    } else {
      persistedSessionId = targetSession.id;
      coachReview.sessionId = targetSession.id;
      ctx.repository.practiceSessions.update({
        ...targetSession,
        plan_json: {
          ...targetSession.plan_json,
          coachReview,
        },
      });
    }
  });

  return {
    coachReview,
    telemetry,
    usageRecord: aiResult.usageRecord,
  };
}

/**
 * Toggles whether a persisted AI Practice Coach review feeds its nextSessionPlan into Today's plan.
 */
export function setCoachReviewAppliedState(
  ctx: ServerStorageContext,
  reviewId: string,
  appliedToTodayPlan: boolean,
): PersistedCoachReview | null {
  let updatedReview: PersistedCoachReview | null = null;

  ctx.adapter.transaction(() => {
    const allSessions = ctx.repository.practiceSessions.list();
    for (const s of allSessions) {
      const rawCoach = s.plan_json?.coachReview;
      if (!rawCoach) continue;
      const parsed = PersistedCoachReviewSchema.safeParse(rawCoach);
      if (!parsed.success) continue;

      if (parsed.data.id === reviewId) {
        const next: PersistedCoachReview = {
          ...parsed.data,
          appliedToTodayPlan,
        };
        ctx.repository.practiceSessions.update({
          ...s,
          plan_json: {
            ...s.plan_json,
            coachReview: next,
          },
        });
        updatedReview = next;
      } else if (appliedToTodayPlan && parsed.data.appliedToTodayPlan) {
        ctx.repository.practiceSessions.update({
          ...s,
          plan_json: {
            ...s.plan_json,
            coachReview: {
              ...parsed.data,
              appliedToTodayPlan: false,
            },
          },
        });
      }
    }
  });

  return updatedReview;
}
