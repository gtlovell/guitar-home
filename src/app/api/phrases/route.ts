import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { PhraseSchema } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { ensurePresetProgressionsSeeded } from "@/server/storage/improv";

export const dynamic = "force-dynamic";

const CreatePhrasePayloadSchema = z.object({
  id: z.string().min(1).optional(),
  progression_id: z.string().min(1),
  style: z.string().min(1),
  difficulty: z.number().int().min(1).max(5),
  position: z.string().min(1),
  notes_json: z.array(z.record(z.string(), z.unknown())),
  fingerprint: z.string().min(1),
  favorite: z.boolean().default(false),
  created_at: z.string().min(1).optional(),
});

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const progressionId = searchParams.get("progressionId")?.trim() || null;
  const favoritesOnly = searchParams.get("favoritesOnly") === "true";
  const limitRaw = Number(searchParams.get("limit") ?? 60);
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(200, Math.round(limitRaw)))
    : 60;

  const { adapter, repository } = await getServerStorage();
  adapter.transaction(() => {
    ensurePresetProgressionsSeeded(repository);
  });

  let phrases = progressionId
    ? repository.phrases.listByProgression(progressionId)
    : repository.progressions
        .list()
        .flatMap((p) => repository.phrases.listByProgression(p.id))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));

  if (favoritesOnly) {
    phrases = phrases.filter((p) => p.favorite);
  }

  return NextResponse.json({ phrases: phrases.slice(0, limit) });
}

export async function POST(request: Request) {
  try {
    const rawBody: unknown = await request.json();
    const parsed = CreatePhrasePayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid phrase payload" },
        { status: 400 },
      );
    }

    const payload = parsed.data;
    const { adapter, repository } = await getServerStorage();

    const saved = adapter.transaction(() => {
      ensurePresetProgressionsSeeded(repository);
      if (!repository.progressions.getById(payload.progression_id)) {
        return null;
      }

      const id = payload.id?.trim() || `phrase-${crypto.randomUUID()}`;
      const existing = repository.phrases.getById(id);
      const entity = PhraseSchema.parse({
        id,
        progression_id: payload.progression_id,
        style: payload.style,
        difficulty: payload.difficulty,
        position: payload.position,
        notes_json: payload.notes_json,
        fingerprint: payload.fingerprint,
        favorite: payload.favorite,
        created_at: payload.created_at ?? new Date().toISOString(),
      });

      return existing
        ? repository.phrases.update(entity)
        : repository.phrases.create(entity);
    });

    if (!saved) {
      return NextResponse.json(
        { error: `Progression "${payload.progression_id}" not found` },
        { status: 404 },
      );
    }

    return NextResponse.json({ phrase: saved }, { status: 201 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save phrase";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
