import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getAIUsageSummaryFromStorage } from "@/server/ai/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const lessonId = url.searchParams.get("lessonId");
  const ctx = await getServerStorage();
  const { summary, lessonUsage } = getAIUsageSummaryFromStorage(ctx, lessonId);

  return NextResponse.json({
    summary,
    lessonUsage,
  });
}
