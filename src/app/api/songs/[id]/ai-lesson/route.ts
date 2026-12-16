import { NextResponse } from "next/server";
import {
  ApprovedAIProviderSchema,
  type ApprovedAIProvider,
  type TranscriptionAudioSource,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  AIProviderError,
  generateMultimodalAILesson,
  type AIVideoFrameAttachment,
} from "@/server/ai";

export const dynamic = "force-dynamic";

interface MultimodalLessonApiBody {
  source?: TranscriptionAudioSource;
  attemptId?: string | null;
  title?: string;
  tuning?: number[];
  capo?: number;
  startSec?: number;
  endSec?: number;
  maxChunkSeconds?: number;
  videoFrames?: AIVideoFrameAttachment[];
  provider?: ApprovedAIProvider;
  model?: string;
  forceRefresh?: boolean;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as MultimodalLessonApiBody;

    let providerOverride: ApprovedAIProvider | undefined;
    if (body.provider !== undefined) {
      const parsed = ApprovedAIProviderSchema.safeParse(body.provider);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: `Provider "${String(body.provider)}" is not allowed. Only openai, gemini, xai, and local are permitted.`,
          },
          { status: 400 },
        );
      }
      providerOverride = parsed.data;
    }

    const ctx = await getServerStorage();
    const result = await generateMultimodalAILesson(ctx, {
      songId: id,
      source: body.source,
      attemptId: body.attemptId ?? null,
      title: body.title,
      tuning: body.tuning,
      capo: body.capo,
      startSec: body.startSec,
      endSec: body.endSec,
      maxChunkSeconds: body.maxChunkSeconds,
      videoFrames: body.videoFrames,
      providerOverride,
      modelOverride: body.model,
      forceRefresh: Boolean(body.forceRefresh),
    });

    return NextResponse.json(result, { status: result.cached ? 200 : 201 });
  } catch (err) {
    const status =
      err instanceof AIProviderError
        ? (err.statusCode ?? 502)
        : err instanceof Error && /not found/i.test(err.message)
          ? 404
          : 400;
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to generate multimodal AI lesson",
      },
      { status },
    );
  }
}
