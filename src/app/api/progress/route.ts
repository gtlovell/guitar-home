import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { loadStudioProgressSnapshot } from "@/server/storage/progress-data";

export const dynamic = "force-dynamic";

export async function GET() {
  const { repository } = await getServerStorage();
  const snapshot = loadStudioProgressSnapshot(repository);

  return NextResponse.json({
    // Preserved M6 fields
    sessionCount: snapshot.sessions.length,
    attemptCount: snapshot.enrichedAttempts.length,
    scoredAttemptCount: snapshot.enrichedAttempts.filter((a) => a.score !== null)
      .length,
    latestBySkill: snapshot.latestBySkill,
    recentAttempts: snapshot.enrichedAttempts.slice(0, 100),
    skillSnapshots: snapshot.skillSnapshots.slice(0, 100),
    // M8 Progress Analytics & Review fields
    consistency: snapshot.analytics.consistency,
    cleanTempoCeilings: snapshot.analytics.cleanTempoCeilings,
    highestCeilingBpm: snapshot.analytics.highestCeilingBpm,
    weeklyTrends: snapshot.analytics.weeklyTrends,
    recentAttemptTrends: snapshot.analytics.recentAttemptTrends,
    skillRadar: snapshot.analytics.skillRadar,
    weakSpots: snapshot.analytics.weakSpots,
    sessions: snapshot.analytics.sessions,
    averageOverallScore: snapshot.analytics.averageOverallScore,
    reviewQueue: snapshot.reviewQueue,
    dueReviewCount: snapshot.reviewQueue.filter((r) => r.isDue).length,
    latestCoachReview: snapshot.latestCoachReview,
    coachReviews: snapshot.coachReviews.slice(0, 10),
  });
}
