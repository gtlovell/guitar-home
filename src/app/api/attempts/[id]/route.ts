import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getServerAssetStore } from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();

  const attempt = repository.attempts.getById(id);
  if (!attempt) {
    return NextResponse.json({ error: "Attempt not found" }, { status: 404 });
  }

  const score = repository.attemptScores.getByAttemptId(id);
  const noteResults = repository.noteResults.listByAttempt(id);
  const drill =
    attempt.target_type === "drill"
      ? repository.drills.getById(attempt.target_id)
      : null;

  return NextResponse.json({
    attempt: {
      ...attempt,
      score,
      noteResults,
      drill,
    },
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();

  const attempt = repository.attempts.getById(id);
  if (!attempt) {
    return NextResponse.json({ error: "Attempt not found" }, { status: 404 });
  }

  if (attempt.recording_path) {
    const assetStore = getServerAssetStore();
    await assetStore.delete(attempt.recording_path).catch(() => undefined);
  }

  repository.attempts.delete(id);
  return NextResponse.json({ deleted: true, id });
}
