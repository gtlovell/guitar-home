import { NextResponse } from "next/server";
import { WaveformPyramidSchema } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getServerAssetStore } from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  if (!repository.songs.getById(id)) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const assetStore = getServerAssetStore();
  const asset = await assetStore.get(`songs/${id}/peaks.json`);
  if (!asset) {
    return NextResponse.json({ peaks: null });
  }

  try {
    const parsed = WaveformPyramidSchema.parse(
      JSON.parse(Buffer.from(asset.data).toString("utf8")),
    );
    return NextResponse.json({ peaks: parsed });
  } catch {
    return NextResponse.json({ peaks: null });
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const song = repository.songs.getById(id);
  if (!song) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const body = await request.json();
  const parsed = WaveformPyramidSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid waveform peak pyramid payload" },
      { status: 400 },
    );
  }

  const assetStore = getServerAssetStore();
  const bytes = new Uint8Array(Buffer.from(JSON.stringify(parsed.data), "utf8"));
  await assetStore.put(`songs/${id}/peaks.json`, bytes, {
    contentType: "application/json",
  });

  if (song.duration <= 0 && parsed.data.durationSeconds > 0) {
    repository.songs.update({
      ...song,
      duration: Number(parsed.data.durationSeconds.toFixed(3)),
    });
  }

  return NextResponse.json({ peaks: parsed.data });
}
