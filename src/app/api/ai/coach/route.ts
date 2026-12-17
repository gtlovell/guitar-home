import { NextResponse } from "next/server";
import { z } from "zod";
import {
  ApprovedAIProviderSchema,
  buildCoachSessionTelemetry,
  estimateCoachCost,
  getDefaultModelForProvider,
  type ApprovedAIProvider,
} from "@/core";
import {
  generateSessionCoachReview,
  setCoachReviewAppliedState,
} from "@/server/ai/coach";
import {
  AIProviderError,
  getAIProviderSettings,
  getAIProviderStatuses,
} from "@/server/ai/service";
import { loadStudioProgressSnapshot } from "@/server/storage/progress-data";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

const PostCoachBodySchema = z.object({
  sessionId: z.string().min(1).nullable().optional(),
  provider: ApprovedAIProviderSchema.optional(),
  model: z.string().min(1).optional(),
  applyToTodayPlan: z.boolean().optional(),
});

const PatchCoachBodySchema = z.object({
  reviewId: z.string().min(1),
  appliedToTodayPlan: z.boolean(),
});

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const sessionId = searchParams.get("sessionId")?.trim() || null;

    const [{ repository }, settings] = await Promise.all([
      getServerStorage(),
      getAIProviderSettings(),
    ]);

    const nowIso = new Date().toISOString();
    const snapshot = loadStudioProgressSnapshot(repository, nowIso);
    const telemetry = buildCoachSessionTelemetry({
      sessions: snapshot.sessions,
      attempts: snapshot.analyticsRecords,
      skillSnapshots: snapshot.skillSnapshots,
      sessionId,
      nowIso,
    });

    const costEstimate = estimateCoachCost({
      provider: settings.provider,
      model: settings.model,
      metricCount: telemetry.metricsCatalog.length,
      attemptCount: telemetry.sessionOverview.scoredAttemptCount,
    });

    const providerStatus =
      getAIProviderStatuses().find((p) => p.provider === settings.provider) ??
      null;

    return NextResponse.json({
      latestReview: snapshot.latestCoachReview,
      history: snapshot.coachReviews.slice(0, 10),
      telemetry,
      costEstimate,
      providerSettings: settings,
      providerConfigured: providerStatus?.configured ?? false,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to load AI Practice Coach telemetry",
      },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const rawBody: unknown = await request.json().catch(() => ({}));
    const parsed = PostCoachBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Invalid AI Practice Coach request body",
        },
        { status: 400 },
      );
    }

    const storage = await getServerStorage();
    const nowIso = new Date().toISOString();

    const result = await generateSessionCoachReview(storage, {
      sessionId: parsed.data.sessionId ?? null,
      providerOverride: parsed.data.provider,
      modelOverride: parsed.data.model,
      applyToTodayPlan: parsed.data.applyToTodayPlan ?? true,
      nowIso,
    });

    const updatedSnapshot = loadStudioProgressSnapshot(
      storage.repository,
      nowIso,
    );
    const settings = await getAIProviderSettings();
    const effectiveProvider: ApprovedAIProvider =
      parsed.data.provider ?? settings.provider;
    const effectiveModel =
      parsed.data.model ??
      (effectiveProvider === settings.provider
        ? settings.model
        : getDefaultModelForProvider(effectiveProvider));

    return NextResponse.json(
      {
        coachReview: result.coachReview,
        telemetry: result.telemetry,
        usageRecord: result.usageRecord,
        plan: updatedSnapshot.daily.plan,
        summary: updatedSnapshot.daily.summary,
        history: updatedSnapshot.coachReviews.slice(0, 10),
        costEstimate: estimateCoachCost({
          provider: effectiveProvider,
          model: effectiveModel,
          metricCount: result.telemetry.metricsCatalog.length,
          attemptCount: result.telemetry.sessionOverview.scoredAttemptCount,
        }),
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof AIProviderError) {
      return NextResponse.json(
        { error: err.message, provider: err.provider },
        { status: err.statusCode ?? 400 },
      );
    }
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to generate AI Practice Coach review",
      },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const rawBody: unknown = await request.json();
    const parsed = PatchCoachBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Invalid coach plan toggle payload",
        },
        { status: 400 },
      );
    }

    const storage = await getServerStorage();
    const updated = setCoachReviewAppliedState(
      storage,
      parsed.data.reviewId,
      parsed.data.appliedToTodayPlan,
    );
    if (!updated) {
      return NextResponse.json(
        { error: `Coach review "${parsed.data.reviewId}" not found.` },
        { status: 404 },
      );
    }

    const snapshot = loadStudioProgressSnapshot(storage.repository);
    return NextResponse.json({
      coachReview: updated,
      plan: snapshot.daily.plan,
      summary: snapshot.daily.summary,
      history: snapshot.coachReviews.slice(0, 10),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to update coach plan state",
      },
      { status: 500 },
    );
  }
}
