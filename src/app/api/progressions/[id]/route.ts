import { NextResponse } from "next/server";
import { z } from "zod";
import {
  ProgressionBarSchema,
  ProgressionSchema,
  createBuiltinBackingTrackEntity,
  validateProgressionBars,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  ensurePresetProgressionsSeeded,
  extractMixFromBackingTrack,
  hydrateProgression,
  isPresetProgressionId,
} from "@/server/storage/improv";

export const dynamic = "force-dynamic";

const ChannelMixSchema = z.object({
  muted: z.boolean(),
  volume: z.number().finite().min(0).max(1),
});

const UpdateProgressionPayloadSchema = z.object({
  name: z.string().trim().min(1).optional(),
  key: z.string().trim().min(1).optional(),
  style: z.string().trim().min(1).optional(),
  tempo: z.number().finite().min(40).max(260).optional(),
  bars_json: z.array(ProgressionBarSchema).min(1).optional(),
  mix: z
    .object({
      drums: ChannelMixSchema,
      bass: ChannelMixSchema,
      keys: ChannelMixSchema,
      guitar: ChannelMixSchema,
    })
    .optional(),
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { adapter, repository } = await getServerStorage();
  adapter.transaction(() => {
    ensurePresetProgressionsSeeded(repository);
  });

  const prog = repository.progressions.getById(id);
  if (!prog) {
    return NextResponse.json({ error: "Progression not found" }, { status: 404 });
  }

  const bt =
    repository.backingTracks
      .list()
      .find((t) => t.source === "builtin" && t.progression_id === prog.id) ??
    null;

  return NextResponse.json({ progression: hydrateProgression(prog, bt) });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const rawBody: unknown = await request.json();
    const parsed = UpdateProgressionPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid update payload" },
        { status: 400 },
      );
    }

    const payload = parsed.data;
    if (payload.bars_json) {
      const validation = validateProgressionBars(payload.bars_json);
      if (!validation.valid) {
        return NextResponse.json(
          { error: validation.errors[0] ?? "Invalid chord symbols" },
          { status: 400 },
        );
      }
    }

    const { adapter, repository } = await getServerStorage();
    const existing = repository.progressions.getById(id);
    if (!existing) {
      return NextResponse.json(
        { error: "Progression not found" },
        { status: 404 },
      );
    }

    const updated = adapter.transaction(() => {
      const nextProg = repository.progressions.update(
        ProgressionSchema.parse({
          id: existing.id,
          name: payload.name ?? existing.name,
          key: payload.key ?? existing.key,
          style: payload.style ?? existing.style,
          bars_json: payload.bars_json ?? existing.bars_json,
        }),
      );

      const existingBt =
        repository.backingTracks
          .list()
          .find(
            (t) => t.source === "builtin" && t.progression_id === existing.id,
          ) ?? null;

      const nextMix = payload.mix ?? extractMixFromBackingTrack(existingBt);
      const nextTempo = payload.tempo ?? existingBt?.tempo ?? 108;

      const nextBtEntity = createBuiltinBackingTrackEntity({
        id: existingBt?.id,
        progressionId: nextProg.id,
        tempo: nextTempo,
        key: nextProg.key,
        mix: nextMix,
      });

      const savedBt = existingBt
        ? repository.backingTracks.update(nextBtEntity)
        : repository.backingTracks.create(nextBtEntity);

      return hydrateProgression(nextProg, savedBt);
    });

    return NextResponse.json({ progression: updated });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update progression";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (isPresetProgressionId(id)) {
    return NextResponse.json(
      { error: "Built-in session presets cannot be deleted (duplicate to customize)." },
      { status: 400 },
    );
  }

  const { adapter, repository } = await getServerStorage();
  const existing = repository.progressions.getById(id);
  if (!existing) {
    return NextResponse.json({ error: "Progression not found" }, { status: 404 });
  }

  adapter.transaction(() => {
    const bts = repository.backingTracks
      .list()
      .filter((t) => t.progression_id === id);
    for (const bt of bts) {
      repository.backingTracks.delete(bt.id);
    }
    repository.progressions.delete(id);
  });

  return NextResponse.json({ deleted: true, id });
}
