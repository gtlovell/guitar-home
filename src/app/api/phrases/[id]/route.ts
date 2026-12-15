import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

const UpdatePhraseSchema = z.object({
  favorite: z.boolean(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const rawBody: unknown = await request.json();
    const parsed = UpdatePhraseSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "favorite boolean is required" },
        { status: 400 },
      );
    }

    const { repository } = await getServerStorage();
    const existing = repository.phrases.getById(id);
    if (!existing) {
      return NextResponse.json({ error: "Phrase not found" }, { status: 404 });
    }

    const updated = repository.phrases.update({
      ...existing,
      favorite: parsed.data.favorite,
    });
    return NextResponse.json({ phrase: updated });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update phrase";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.phrases.getById(id);
  if (!existing) {
    return NextResponse.json({ error: "Phrase not found" }, { status: 404 });
  }

  repository.phrases.delete(id);
  return NextResponse.json({ deleted: true, id });
}
