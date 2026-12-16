import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deleteRiffBackingTrack,
  hydrateRiffBackingTrack,
  updateRiffBackingTrackState,
} from "@/server/backing";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

const ChannelPatchSchema = z.object({
  gain: z.number().finite().min(0).max(1.5).optional(),
  muted: z.boolean().optional(),
  solo: z.boolean().optional(),
});

const PatchBackingTrackSchema = z.object({
  title: z.string().min(1).optional(),
  nudgeMs: z.number().finite().min(-500).max(500).optional(),
  loopStartBar: z.number().int().min(1).optional(),
  loopEndBar: z.number().int().min(1).optional(),
  mix: z
    .object({
      riff: ChannelPatchSchema.optional(),
      drums: ChannelPatchSchema.optional(),
      bass: ChannelPatchSchema.optional(),
      keys: ChannelPatchSchema.optional(),
    })
    .optional(),
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const row = repository.backingTracks.getById(id);
  if (!row) {
    return NextResponse.json({ error: "Backing track not found" }, { status: 404 });
  }
  const hydrated = hydrateRiffBackingTrack(row);
  if (!hydrated) {
    return NextResponse.json({ backingTrack: row });
  }
  return NextResponse.json({ backingTrack: hydrated });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = PatchBackingTrackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid backing track update payload", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const updated = await updateRiffBackingTrackState(id, parsed.data);
  if (!updated) {
    return NextResponse.json({ error: "Backing track not found" }, { status: 404 });
  }
  return NextResponse.json({ backingTrack: updated });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const deleted = await deleteRiffBackingTrack(id);
  if (!deleted) {
    return NextResponse.json({ error: "Backing track not found" }, { status: 404 });
  }
  return NextResponse.json({ deleted: true, id });
}
