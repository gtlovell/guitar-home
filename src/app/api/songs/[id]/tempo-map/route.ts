import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  applyTempoMapOverride,
  type TempoBeat,
  type TempoMap,
  type TempoMapBeatEdit,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getProcessingJobManager } from "@/server/processing/job-runner";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const song = repository.songs.getById(id);
  if (!song) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const tempoMap =
    (song.tempo_map_id ? repository.tempoMaps.getById(song.tempo_map_id) : null) ??
    repository.tempoMaps.listBySong(id)[0] ??
    null;

  return NextResponse.json({ tempoMap });
}

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const song = repository.songs.getById(id);
  if (!song) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const job = getProcessingJobManager().startBeatTrackingJob(id);
  return NextResponse.json({ job }, { status: 202 });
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

  const body = (await request.json()) as {
    bpmOverride?: number;
    timeSignature?: string;
    downbeatOffsetSeconds?: number;
    beatPhaseShift?: number;
    halfDoubleFactor?: 0.5 | 1 | 2;
    beatEdit?: TempoMapBeatEdit;
    editedBeats?: TempoBeat[];
  };

  const existing =
    (song.tempo_map_id ? repository.tempoMaps.getById(song.tempo_map_id) : null) ??
    repository.tempoMaps.listBySong(id)[0] ??
    null;

  const updatedGrid = applyTempoMapOverride(
    existing?.beats_json ?? [],
    existing?.bpm_estimate ?? 120,
    existing?.time_signature ?? "4/4",
    {
      bpmOverride:
        typeof body.bpmOverride === "number" && Number.isFinite(body.bpmOverride)
          ? body.bpmOverride
          : undefined,
      timeSignature:
        typeof body.timeSignature === "string" && body.timeSignature.includes("/")
          ? body.timeSignature
          : undefined,
      downbeatOffsetSeconds:
        typeof body.downbeatOffsetSeconds === "number" &&
        Number.isFinite(body.downbeatOffsetSeconds)
          ? body.downbeatOffsetSeconds
          : undefined,
      beatPhaseShift:
        typeof body.beatPhaseShift === "number" &&
        Number.isFinite(body.beatPhaseShift)
          ? body.beatPhaseShift
          : undefined,
      halfDoubleFactor:
        body.halfDoubleFactor === 0.5 ||
        body.halfDoubleFactor === 1 ||
        body.halfDoubleFactor === 2
          ? body.halfDoubleFactor
          : undefined,
      beatEdit: body.beatEdit,
      editedBeats: Array.isArray(body.editedBeats) ? body.editedBeats : undefined,
      durationSeconds: Math.max(1, song.duration),
    },
  );

  let saved: TempoMap;
  if (existing) {
    saved = repository.tempoMaps.update({
      id: existing.id,
      song_id: id,
      beats_json: updatedGrid.beats,
      bpm_estimate: updatedGrid.bpmEstimate,
      time_signature: updatedGrid.timeSignature,
    });
  } else {
    saved = repository.tempoMaps.create({
      id: `tmap-${id}-${crypto.randomUUID().slice(0, 6)}`,
      song_id: id,
      beats_json: updatedGrid.beats,
      bpm_estimate: updatedGrid.bpmEstimate,
      time_signature: updatedGrid.timeSignature,
    });
  }

  if (song.tempo_map_id !== saved.id) {
    repository.songs.update({ ...song, tempo_map_id: saved.id });
  }

  return NextResponse.json({ tempoMap: saved });
}
