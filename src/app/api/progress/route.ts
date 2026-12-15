import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

export async function GET() {
  const { repository } = await getServerStorage();

  const sessions = repository.practiceSessions.list();
  const drills = repository.drills.list();
  const drillsById = new Map(drills.map((d) => [d.id, d]));

  const attempts = sessions
    .flatMap((s) => repository.attempts.listBySession(s.id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  const enrichedAttempts = attempts.slice(0, 30).map((attempt) => ({
    ...attempt,
    score: repository.attemptScores.getByAttemptId(attempt.id),
    noteResultCount: repository.noteResults.listByAttempt(attempt.id).length,
    drill:
      attempt.target_type === "drill"
        ? drillsById.get(attempt.target_id) ?? null
        : null,
  }));

  const snapshots = repository.skillSnapshots.list();
  const latestBySkill: Record<
    string,
    { value: number; date: string; count: number }
  > = {};

  for (const snap of snapshots) {
    const existing = latestBySkill[snap.skill];
    if (!existing) {
      latestBySkill[snap.skill] = {
        value: snap.value,
        date: snap.date,
        count: 1,
      };
    } else {
      existing.count += 1;
    }
  }

  return NextResponse.json({
    sessionCount: sessions.length,
    attemptCount: attempts.length,
    scoredAttemptCount: enrichedAttempts.filter((a) => a.score !== null).length,
    latestBySkill,
    recentAttempts: enrichedAttempts,
    skillSnapshots: snapshots.slice(0, 50),
  });
}
