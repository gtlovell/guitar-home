import { NextResponse } from "next/server";
import { sortStemsCanonical, type StemSeparationModel } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getServerAssetStore } from "@/server/storage/assets";
import { getProcessingJobManager } from "@/server/processing/job-runner";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const song = repository.songs.getById(id);
  if (!song) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const stems = sortStemsCanonical(repository.stems.listBySong(id));
  return NextResponse.json({ stems });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const song = repository.songs.getById(id);
  if (!song) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  let model: StemSeparationModel = "htdemucs_6s";
  try {
    const body = (await request.json()) as { model?: string };
    if (body.model === "bs-roformer" || body.model === "htdemucs_6s") {
      model = body.model;
    }
  } catch {
    // Use default htdemucs_6s when body is empty
  }

  const job = getProcessingJobManager().startStemSeparationJob(id, model);
  return NextResponse.json({ job }, { status: 202 });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const song = repository.songs.getById(id);
  if (!song) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const assetStore = getServerAssetStore();
  const existing = repository.stems.listBySong(id);
  for (const stem of existing) {
    await assetStore.delete(stem.file_path).catch(() => undefined);
    repository.stems.delete(stem.id);
  }

  return NextResponse.json({ deletedCount: existing.length });
}
