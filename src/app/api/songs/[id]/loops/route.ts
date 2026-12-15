import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { LoopSchema } from "@/core";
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
  return NextResponse.json({ loops: repository.loops.listBySong(id) });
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
    label?: string;
    start_time?: number;
    end_time?: number;
    speed?: number;
    lesson_id?: string | null;
  };

  const parsed = LoopSchema.safeParse({
    id: `loop-${crypto.randomUUID()}`,
    song_id: id,
    lesson_id: body.lesson_id ?? null,
    label: typeof body.label === "string" ? body.label.trim() : "",
    start_time: Number(body.start_time ?? 0),
    end_time: Number(body.end_time ?? 0),
    speed: Number(body.speed ?? 1.0),
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid loop payload" },
      { status: 400 },
    );
  }

  const created = repository.loops.create(parsed.data);
  return NextResponse.json({ loop: created }, { status: 201 });
}
