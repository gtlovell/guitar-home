import { NextResponse } from "next/server";
import {
  ApprovedAIProviderSchema,
  type ApprovedAIProvider,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { AIProviderError, generateProposeFix } from "@/server/ai";

export const dynamic = "force-dynamic";

interface ProposeFixApiBody {
  startBar?: number;
  endBar?: number;
  userHint?: string;
  provider?: ApprovedAIProvider;
  model?: string;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as ProposeFixApiBody;

    const startBar = Math.max(1, Math.round(Number(body.startBar) || 1));
    const endBar = Math.max(startBar, Math.round(Number(body.endBar) || startBar));

    let providerOverride: ApprovedAIProvider | undefined;
    if (body.provider !== undefined) {
      const parsed = ApprovedAIProviderSchema.safeParse(body.provider);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: `Provider "${String(body.provider)}" is not allowed.`,
          },
          { status: 400 },
        );
      }
      providerOverride = parsed.data;
    }

    const ctx = await getServerStorage();
    const proposal = await generateProposeFix(ctx, {
      lessonId: id,
      startBar,
      endBar,
      userHint: body.userHint,
      providerOverride,
      modelOverride: body.model,
    });

    return NextResponse.json(proposal, { status: 200 });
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
            : "Failed to propose tab fix",
      },
      { status },
    );
  }
}
