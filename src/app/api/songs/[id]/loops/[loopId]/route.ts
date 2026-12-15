import { NextResponse } from "next/server";
import { LoopSchema } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; loopId: string }> },
) {
  const { id, loopId } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.loops.getById(loopId);
  if (!existing || existing.song_id !== id) {
    return NextResponse.json({ error: "Loop not found" }, { status: 404 });
  }

  const body = (await request.json()) as {
    label?: string;
    start_time?: number;
    end_time?: number;
    speed?: number;
    lesson_id?: string | null;
  };

  const parsed = LoopSchema.safeParse({
    ...existing,
    label:
      typeof body.label === "string" ? body.label.trim() : existing.label,
    start_time:
      body.start_time !== undefined ? Number(body.start_time) : existing.start_time,
    end_time:
      body.end_time !== undefined ? Number(body.end_time) : existing.end_time,
    speed: body.speed !== undefined ? Number(body.speed) : existing.speed,
    lesson_id:
      body.lesson_id !== undefined ? body.lesson_id : existing.lesson_id,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid loop update" },
      { status: 400 },
    );
  }

  const updated = repository.loops.update(parsed.data);
  return NextResponse.json({ loop: updated });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string; loopId: string }> },
) {
  const { id, loopId } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.loops.getById(loopId);
  if (!existing || existing.song_id !== id) {
    return NextResponse.json({ error: "Loop not found" }, { status: 404 });
  }

  repository.loops.delete(loopId);
  return NextResponse.json({ deleted: true, id: loopId });
}
