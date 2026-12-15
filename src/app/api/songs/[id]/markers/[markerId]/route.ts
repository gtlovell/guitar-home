import { NextResponse } from "next/server";
import { MarkerSchema } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; markerId: string }> },
) {
  const { id, markerId } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.markers.getById(markerId);
  if (!existing || existing.song_id !== id) {
    return NextResponse.json({ error: "Marker not found" }, { status: 404 });
  }

  const body = (await request.json()) as {
    name?: string;
    start_time?: number;
    end_time?: number;
  };

  const parsed = MarkerSchema.safeParse({
    ...existing,
    name:
      typeof body.name === "string" ? body.name.trim() : existing.name,
    start_time:
      body.start_time !== undefined ? Number(body.start_time) : existing.start_time,
    end_time:
      body.end_time !== undefined ? Number(body.end_time) : existing.end_time,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid marker update" },
      { status: 400 },
    );
  }

  const updated = repository.markers.update(parsed.data);
  return NextResponse.json({ marker: updated });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string; markerId: string }> },
) {
  const { id, markerId } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.markers.getById(markerId);
  if (!existing || existing.song_id !== id) {
    return NextResponse.json({ error: "Marker not found" }, { status: 404 });
  }

  repository.markers.delete(markerId);
  return NextResponse.json({ deleted: true, id: markerId });
}
