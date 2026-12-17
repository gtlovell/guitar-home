import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { loadStudioProgressSnapshot } from "@/server/storage/progress-data";

export const dynamic = "force-dynamic";

export async function GET() {
  const { repository } = await getServerStorage();
  const snapshot = loadStudioProgressSnapshot(repository);

  return NextResponse.json({
    plan: snapshot.daily.plan,
    summary: snapshot.daily.summary,
    consistency: snapshot.analytics.consistency,
    weakSpots: snapshot.analytics.weakSpots,
    activeSession: snapshot.todaySession,
    reviewQueue: snapshot.reviewQueue,
    latestCoachReview: snapshot.latestCoachReview,
  });
}
