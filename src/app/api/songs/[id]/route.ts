import { NextResponse } from "next/server";
import {
  SongSourceTypeSchema,
  WaveformPyramidSchema,
  sortStemsCanonical,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getServerAssetStore } from "@/server/storage/assets";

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

  const markers = repository.markers.listBySong(id);
  const loops = repository.loops.listBySong(id);
  const attempts = repository.attempts.listByTarget("song", id);
  const stems = sortStemsCanonical(repository.stems.listBySong(id));
  const tempoMap =
    (song.tempo_map_id ? repository.tempoMaps.getById(song.tempo_map_id) : null) ??
    repository.tempoMaps.listBySong(id)[0] ??
    null;

  const assetStore = getServerAssetStore();
  let peaks = null;
  const peaksAsset = await assetStore.get(`songs/${id}/peaks.json`);
  if (peaksAsset) {
    try {
      const parsed = WaveformPyramidSchema.safeParse(
        JSON.parse(Buffer.from(peaksAsset.data).toString("utf8")),
      );
      if (parsed.success) {
        peaks = parsed.data;
      }
    } catch {
      peaks = null;
    }
  }

  let sampleRate: number | null = peaks?.sampleRate ?? null;
  if (!sampleRate) {
    const audioAsset = await assetStore.get(song.file_path);
    const metaRate = Number(audioAsset?.metadata.custom?.sampleRate ?? 0);
    if (Number.isFinite(metaRate) && metaRate > 0) {
      sampleRate = metaRate;
    }
  }

  return NextResponse.json({
    song,
    sampleRate,
    markers,
    loops,
    attempts,
    stems,
    tempoMap,
    peaks,
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.songs.getById(id);
  if (!existing) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const body = (await request.json()) as {
    title?: string;
    artist?: string | null;
    key?: string | null;
    source_type?: string;
    duration?: number;
  };

  let nextSourceType = existing.source_type;
  if (body.source_type !== undefined) {
    const parsed = SongSourceTypeSchema.safeParse(body.source_type);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid source_type" },
        { status: 400 },
      );
    }
    nextSourceType = parsed.data;
  }

  const updated = repository.songs.update({
    ...existing,
    title:
      typeof body.title === "string" && body.title.trim().length > 0
        ? body.title.trim()
        : existing.title,
    artist: body.artist !== undefined ? body.artist : existing.artist,
    key: body.key !== undefined ? body.key : existing.key,
    source_type: nextSourceType,
    duration:
      typeof body.duration === "number" &&
      Number.isFinite(body.duration) &&
      body.duration >= 0
        ? body.duration
        : existing.duration,
  });

  return NextResponse.json({ song: updated });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.songs.getById(id);
  if (!existing) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const assetStore = getServerAssetStore();
  await assetStore.delete(existing.file_path).catch(() => undefined);
  await assetStore.delete(`songs/${id}/peaks.json`).catch(() => undefined);
  for (const stem of repository.stems.listBySong(id)) {
    await assetStore.delete(stem.file_path).catch(() => undefined);
  }
  const lessonTabIds = repository.lessons
    .listBySong(id)
    .map((lesson) => lesson.tab_id);
  repository.songs.delete(id);
  for (const tabId of lessonTabIds) {
    repository.tabs.delete(tabId);
  }

  return NextResponse.json({ deleted: true, id });
}
