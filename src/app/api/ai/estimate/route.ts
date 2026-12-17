import { NextResponse } from "next/server";
import {
  ApprovedAIProviderSchema,
  estimateCoachCost,
  estimateMultimodalJobCost,
  estimateProposeFixCost,
  estimateVideoOverlayRefinementCost,
  getDefaultModelForProvider,
  type ApprovedAIProvider,
} from "@/core";
import { getAIProviderSettings, getAIProviderStatuses } from "@/server/ai/service";

export const dynamic = "force-dynamic";

interface EstimateRequestBody {
  kind: "multimodal_lesson" | "propose_fix" | "coach" | "video_overlay";
  durationSeconds?: number;
  maxChunkSeconds?: number;
  videoFrameCount?: number;
  frameCount?: number;
  keyframeCount?: number;
  noteCount?: number;
  hintLength?: number;
  metricCount?: number;
  attemptCount?: number;
  provider?: ApprovedAIProvider;
  model?: string;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as EstimateRequestBody;
    const settings = await getAIProviderSettings();

    let provider: ApprovedAIProvider = settings.provider;
    if (body.provider !== undefined) {
      const parsed = ApprovedAIProviderSchema.safeParse(body.provider);
      if (!parsed.success) {
        return NextResponse.json(
          { error: `Provider "${String(body.provider)}" is not allowed.` },
          { status: 400 },
        );
      }
      provider = parsed.data;
    }

    const model =
      body.model?.trim() ||
      (provider === settings.provider
        ? settings.model
        : getDefaultModelForProvider(provider));

    const durationSeconds = Math.max(0.5, Number(body.durationSeconds) || 8);

    const estimate =
      body.kind === "video_overlay"
        ? estimateVideoOverlayRefinementCost({
            provider,
            model,
            frameCount: body.frameCount,
            keyframeCount: body.keyframeCount ?? body.videoFrameCount,
            durationSeconds,
          })
        : body.kind === "coach"
          ? estimateCoachCost({
              provider,
              model,
              metricCount: body.metricCount,
              attemptCount: body.attemptCount,
            })
          : body.kind === "propose_fix"
            ? estimateProposeFixCost({
                provider,
                model,
                durationSeconds,
                noteCount: Math.max(1, Number(body.noteCount) || 6),
                hintLength: Math.max(0, Number(body.hintLength) || 0),
              })
            : estimateMultimodalJobCost({
                provider,
                model,
                durationSeconds,
                maxChunkSeconds: body.maxChunkSeconds,
                videoFrameCount: body.videoFrameCount,
              });

    const statusInfo =
      getAIProviderStatuses().find((p) => p.provider === provider) ?? null;

    return NextResponse.json({
      estimate,
      providerConfigured: statusInfo?.configured ?? false,
      allowSimulatedFallback: settings.allowSimulatedFallback,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to estimate AI job cost",
      },
      { status: 400 },
    );
  }
}
