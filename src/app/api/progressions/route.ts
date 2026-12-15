import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  DEFAULT_BACKING_MIX,
  ProgressionBarSchema,
  ProgressionSchema,
  createBuiltinBackingTrackEntity,
  validateProgressionBars,
  type BackingChannelMix,
  type BackingTrack,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  ensurePresetProgressionsSeeded,
  hydrateProgression,
} from "@/server/storage/improv";

export const dynamic = "force-dynamic";

const ChannelMixSchema = z.object({
  muted: z.boolean(),
  volume: z.number().finite().min(0).max(1),
});

const CreateProgressionPayloadSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1, "Progression name is required"),
  key: z.string().trim().min(1, "Key is required"),
  style: z.string().trim().min(1).default("fusion_legato"),
  tempo: z.number().finite().min(40).max(260).default(108),
  bars_json: z.array(ProgressionBarSchema).min(1, "At least 1 bar is required"),
  mix: z
    .object({
      drums: ChannelMixSchema,
      bass: ChannelMixSchema,
      keys: ChannelMixSchema,
      guitar: ChannelMixSchema,
    })
    .optional(),
});

export async function GET() {
  const { adapter, repository } = await getServerStorage();

  adapter.transaction(() => {
    ensurePresetProgressionsSeeded(repository);
  });

  const allProgressions = repository.progressions.list();
  const allBackingTracks = repository.backingTracks.list();
  const btByProgression = new Map<string, BackingTrack>();
  for (const bt of allBackingTracks) {
    if (bt.source === "builtin" && bt.progression_id) {
      btByProgression.set(bt.progression_id, bt);
    }
  }

  const hydrated = allProgressions.map((prog) =>
    hydrateProgression(prog, btByProgression.get(prog.id) ?? null),
  );

  // Order presets first in canonical session order, then custom user progressions alphabetically
  hydrated.sort((a, b) => {
    if (a.isPreset && !b.isPreset) return -1;
    if (!a.isPreset && b.isPreset) return 1;
    return a.name.localeCompare(b.name);
  });

  return NextResponse.json({ progressions: hydrated });
}

export async function POST(request: Request) {
  try {
    const rawBody: unknown = await request.json();
    const parsed = CreateProgressionPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid progression payload",
        },
        { status: 400 },
      );
    }

    const payload = parsed.data;
    const validation = validateProgressionBars(payload.bars_json);
    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.errors[0] ?? "Invalid chord symbols in progression", details: validation.errors },
        { status: 400 },
      );
    }

    const { adapter, repository } = await getServerStorage();
    const progId = payload.id?.trim() || `prog-${crypto.randomUUID()}`;

    const created = adapter.transaction(() => {
      ensurePresetProgressionsSeeded(repository);

      const prog = repository.progressions.create(
        ProgressionSchema.parse({
          id: progId,
          name: payload.name,
          key: payload.key,
          bars_json: payload.bars_json,
          style: payload.style,
        }),
      );

      const mix: BackingChannelMix = payload.mix ?? DEFAULT_BACKING_MIX;
      const bt = repository.backingTracks.create(
        createBuiltinBackingTrackEntity({
          progressionId: prog.id,
          tempo: payload.tempo,
          key: prog.key,
          mix,
        }),
      );

      return hydrateProgression(prog, bt);
    });

    return NextResponse.json({ progression: created }, { status: 201 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to create progression";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
