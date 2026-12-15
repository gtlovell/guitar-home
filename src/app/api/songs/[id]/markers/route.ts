import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { MarkerSchema } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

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
  return NextResponse.json({ markers: repository.markers.listBySong(id) });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  if (!repository.songs.getById(id)) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const body = (await request.json()) as {
    name?: string;
    start_time?: number;
    end_time?: number;
  };

  const parsed = MarkerSchema.safeParse({
    id: `marker-${crypto.randomUUID()}`,
    song_id: id,
    name: typeof body.name === "string" ? body.name.trim() : "",
    start_time: Number(body.start_time ?? 0),
    end_time: Number(body.end_time ?? body.start_time ?? 0),
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid marker payload" },
      { status: 400 },
    );
  }

  const created = repository.markers.create(parsed.data);
  return NextResponse.json({ marker: created }, { status: 201 });
}
