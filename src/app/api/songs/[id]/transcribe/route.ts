import { NextResponse } from "next/server";
import {
  normalizeTranscriptionSettings,
  type TranscriptionAudioSource,
  type TranscriptionSettings,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getProcessingJobManager } from "@/server/processing/job-runner";

export const dynamic = "force-dynamic";

interface TranscribeRequestBody {
  source?: TranscriptionAudioSource;
  attemptId?: string | null;
  title?: string;
  tuning?: number[];
  capo?: number;
  settings?: Partial<TranscriptionSettings>;
  /** When true (default for web UI), returns browser_fallback_required when ML worker is offline so the browser runs @spotify/basic-pitch off the main thread. */
  preferBrowserWorker?: boolean;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const { repository } = await getServerStorage();
    const song = repository.songs.getById(id);
    if (!song) {
      return NextResponse.json({ error: "Song not found" }, { status: 404 });
    }

    let body: TranscribeRequestBody = {};
    try {
      body = (await request.json()) as TranscribeRequestBody;
    } catch {
      body = {};
    }

    const settings = normalizeTranscriptionSettings(body.settings);
    const preferBrowserWorker = body.preferBrowserWorker !== false;

    // Resolve target audio URL & source label so either ML worker or browser worker can use the exact same source
    let audioSourceUsed: TranscriptionAudioSource = "song_mix";
    let audioUrl = `/api/songs/${song.id}/audio`;

    if (body.source === "attempt" && body.attemptId) {
      const attempt = repository.attempts.getById(body.attemptId);
      if (!attempt?.recording_path) {
        return NextResponse.json(
          { error: `Recorded DI take ${body.attemptId} not found` },
          { status: 404 },
        );
      }
      audioSourceUsed = "attempt";
      audioUrl = `/api/attempts/${attempt.id}/audio`;
    } else if (body.source === "guitar_stem" || !body.source) {
      const guitarStem = repository.stems
        .listBySong(song.id)
        .find((s) => s.kind === "guitar");
      if (guitarStem) {
        audioSourceUsed = "guitar_stem";
        audioUrl = `/api/songs/${song.id}/stems/${guitarStem.id}/audio`;
      } else if (body.source === "guitar_stem") {
        return NextResponse.json(
          {
            error:
              "Isolated guitar stem not found. Separate stems first or switch source to Full Song / Dry-DI Take.",
          },
          { status: 400 },
        );
      }
    }

    const manager = getProcessingJobManager();
    const { online } = await manager.checkMlWorkerOnline();

    if (!online && preferBrowserWorker) {
      const tempoMap =
        (song.tempo_map_id
          ? repository.tempoMaps.getById(song.tempo_map_id)
          : null) ??
        repository.tempoMaps.listBySong(song.id)[0] ??
        null;

      return NextResponse.json({
        mode: "browser-fallback",
        audioUrl,
        audioSourceUsed,
        songTitle: song.title,
        songDuration: song.duration,
        tempoMap,
        settings,
      });
    }

    const job = manager.startTranscriptionJob(song.id, {
      source: audioSourceUsed,
      attemptId: body.attemptId ?? null,
      title: body.title,
      tuning: body.tuning,
      capo: body.capo,
      settings,
    });

    return NextResponse.json(
      {
        mode: online ? "ml-worker" : "server-fallback",
        audioSourceUsed,
        job,
      },
      { status: 202 },
    );
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to initiate local guitar transcription",
      },
      { status: 500 },
    );
  }
}
