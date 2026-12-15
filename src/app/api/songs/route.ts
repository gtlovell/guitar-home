import crypto from "node:crypto";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  SongSourceTypeSchema,
  WaveformPyramidSchema,
  decodeWavPcm,
  buildWaveformPyramid,
  type Song,
  type WaveformPyramid,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  getAudioExtension,
  getMimeTypeForAudioPath,
  getServerAssetStore,
} from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET() {
  const { repository } = await getServerStorage();
  const songs = repository.songs.list();
  const enriched = songs.map((song) => ({
    ...song,
    markerCount: repository.markers.listBySong(song.id).length,
    loopCount: repository.loops.listBySong(song.id).length,
    takeCount: repository.attempts.listByTarget("song", song.id).length,
    stemCount: repository.stems.listBySong(song.id).length,
    hasTempoMap:
      Boolean(song.tempo_map_id) ||
      repository.tempoMaps.listBySong(song.id).length > 0,
  }));

  return NextResponse.json({ songs: enriched });
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing audio file upload" },
        { status: 400 },
      );
    }

    const ext = getAudioExtension(file.name);
    if (!ext) {
      return NextResponse.json(
        {
          error:
            "Unsupported audio format. Please import WAV, MP3, FLAC, or M4A files.",
        },
        { status: 400 },
      );
    }

    const rawSourceType = String(formData.get("source_type") ?? "file");
    const parsedSourceType = SongSourceTypeSchema.safeParse(rawSourceType);
    if (!parsedSourceType.success) {
      return NextResponse.json(
        { error: "Invalid source_type. Expected 'file', 'suno', or 'url'." },
        { status: 400 },
      );
    }

    const baseTitle = path
      .basename(file.name, path.extname(file.name))
      .replace(/[_-]+/g, " ")
      .trim();
    const title =
      String(formData.get("title") ?? "").trim() || baseTitle || "Untitled Track";
    const artistRaw = String(formData.get("artist") ?? "").trim();
    const artist = artistRaw.length > 0 ? artistRaw : null;
    const keyRaw = String(formData.get("key") ?? "").trim();
    const key = keyRaw.length > 0 ? keyRaw : null;

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0) {
      return NextResponse.json(
        { error: "Uploaded audio file is empty" },
        { status: 400 },
      );
    }

    let duration = Number(formData.get("duration") ?? 0);
    let sampleRate = Number(formData.get("sampleRate") ?? 0);
    let peaks: WaveformPyramid | null = null;

    const peaksRaw = formData.get("peaksJson");
    if (typeof peaksRaw === "string" && peaksRaw.trim().length > 0) {
      try {
        const parsedPeaks = WaveformPyramidSchema.safeParse(JSON.parse(peaksRaw));
        if (parsedPeaks.success) {
          peaks = parsedPeaks.data;
          if (!Number.isFinite(duration) || duration <= 0) {
            duration = peaks.durationSeconds;
          }
          if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
            sampleRate = peaks.sampleRate;
          }
        }
      } catch {
        // Ignore malformed peaksJson; will compute fallback if WAV
      }
    }

    // If WAV and client did not pre-decode peaks/duration, decode server-side in pure TS
    if (ext === ".wav" && (!peaks || duration <= 0)) {
      try {
        const decoded = decodeWavPcm(bytes);
        if (duration <= 0) duration = decoded.durationSeconds;
        if (sampleRate <= 0) sampleRate = decoded.sampleRate;
        if (!peaks) {
          peaks = buildWaveformPyramid(decoded.channels, decoded.sampleRate);
        }
      } catch {
        // Fall through with whatever metadata we have
      }
    }

    if (!Number.isFinite(duration) || duration < 0) {
      duration = 0;
    }

    const songId = `song-${crypto.randomUUID()}`;
    const audioAssetKey = `songs/${songId}/audio${ext}`;
    const peaksAssetKey = `songs/${songId}/peaks.json`;
    const assetStore = getServerAssetStore();

    await assetStore.put(audioAssetKey, bytes, {
      contentType: file.type || getMimeTypeForAudioPath(audioAssetKey),
      custom: {
        originalFileName: file.name,
        sampleRate: sampleRate > 0 ? String(Math.round(sampleRate)) : "",
      },
    });

    if (peaks) {
      const peaksBytes = new Uint8Array(
        Buffer.from(JSON.stringify(peaks), "utf8"),
      );
      await assetStore.put(peaksAssetKey, peaksBytes, {
        contentType: "application/json",
      });
    }

    const { repository } = await getServerStorage();
    const song: Song = repository.songs.create({
      id: songId,
      title,
      artist,
      source_type: parsedSourceType.data,
      file_path: audioAssetKey,
      duration: Number(duration.toFixed(3)),
      tempo_map_id: null,
      key,
      created_at: new Date().toISOString(),
    });

    return NextResponse.json(
      {
        song: {
          ...song,
          markerCount: 0,
          loopCount: 0,
          takeCount: 0,
        },
        sampleRate: sampleRate > 0 ? Math.round(sampleRate) : null,
        peaks,
      },
      { status: 201 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to import song";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
