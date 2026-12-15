import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { AttemptSchema, TargetTypeSchema } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getServerAssetStore } from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const targetTypeRaw = searchParams.get("targetType");
  const targetId = searchParams.get("targetId");
  const { repository } = await getServerStorage();

  if (targetTypeRaw && targetId) {
    const parsedType = TargetTypeSchema.safeParse(targetTypeRaw);
    if (!parsedType.success) {
      return NextResponse.json(
        { error: "Invalid targetType query parameter" },
        { status: 400 },
      );
    }
    const attempts = repository.attempts.listByTarget(parsedType.data, targetId);
    const assetStore = getServerAssetStore();
    const enriched = await Promise.all(
      attempts.map(async (attempt) => {
        let startOffsetSeconds = 0;
        let calibratedLatencyMs = 0;
        let sampleRate = 48000;
        if (attempt.recording_path) {
          const asset = await assetStore.get(attempt.recording_path);
          if (asset?.metadata.custom) {
            startOffsetSeconds = Number(asset.metadata.custom.startOffsetSeconds ?? 0);
            calibratedLatencyMs = Number(asset.metadata.custom.calibratedLatencyMs ?? 0);
            sampleRate = Number(asset.metadata.custom.sampleRate ?? 48000);
          }
        }
        return {
          ...attempt,
          startOffsetSeconds,
          calibratedLatencyMs,
          sampleRate,
        };
      }),
    );
    return NextResponse.json({ attempts: enriched });
  }

  // Fallback: list latest practice session's attempts
  const sessions = repository.practiceSessions.list();
  const attempts = sessions.flatMap((s) => repository.attempts.listBySession(s.id));
  return NextResponse.json({ attempts });
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing recorded WAV file" },
        { status: 400 },
      );
    }

    const targetTypeParsed = TargetTypeSchema.safeParse(
      String(formData.get("target_type") ?? "song"),
    );
    if (!targetTypeParsed.success) {
      return NextResponse.json(
        { error: "Invalid target_type" },
        { status: 400 },
      );
    }

    const targetId = String(formData.get("target_id") ?? "").trim();
    if (!targetId) {
      return NextResponse.json(
        { error: "target_id is required" },
        { status: 400 },
      );
    }

    const tempo = Number(formData.get("tempo") ?? 108);
    const speed = Number(formData.get("speed") ?? 1.0);
    const startOffsetSeconds = Number(formData.get("start_offset_seconds") ?? 0);
    const calibratedLatencyMs = Number(formData.get("calibrated_latency_ms") ?? 0);
    const sampleRate = Number(formData.get("sample_rate") ?? 48000);
    let sessionId = String(formData.get("session_id") ?? "").trim();

    const { repository } = await getServerStorage();
    if (!sessionId || !repository.practiceSessions.getById(sessionId)) {
      // Reuse most recent open session or create a new practice session
      const existingSessions = repository.practiceSessions.list();
      const openSession = existingSessions.find((s) => s.ended_at === null);
      if (openSession) {
        sessionId = openSession.id;
      } else {
        const createdSession = repository.practiceSessions.create({
          id: `session-${crypto.randomUUID()}`,
          started_at: new Date().toISOString(),
          ended_at: null,
          plan_json: { source: "m1-di-recording" },
          notes: null,
        });
        sessionId = createdSession.id;
      }
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0) {
      return NextResponse.json(
        { error: "Recorded WAV file is empty" },
        { status: 400 },
      );
    }

    const attemptId = `attempt-${crypto.randomUUID()}`;
    const recordingPath = `takes/${attemptId}.wav`;
    const assetStore = getServerAssetStore();

    await assetStore.put(recordingPath, bytes, {
      contentType: "audio/wav",
      custom: {
        startOffsetSeconds: String(
          Number.isFinite(startOffsetSeconds) ? startOffsetSeconds : 0,
        ),
        calibratedLatencyMs: String(
          Number.isFinite(calibratedLatencyMs) ? calibratedLatencyMs : 0,
        ),
        sampleRate: String(
          Number.isFinite(sampleRate) && sampleRate > 0
            ? Math.round(sampleRate)
            : 48000,
        ),
      },
    });

    const parsed = AttemptSchema.safeParse({
      id: attemptId,
      session_id: sessionId,
      target_type: targetTypeParsed.data,
      target_id: targetId,
      tempo: Number.isFinite(tempo) && tempo > 0 ? tempo : 108,
      speed: Number.isFinite(speed)
        ? Math.max(0.25, Math.min(1.0, speed))
        : 1.0,
      recording_path: recordingPath,
      created_at: new Date().toISOString(),
    });

    if (!parsed.success) {
      await assetStore.delete(recordingPath).catch(() => undefined);
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid attempt payload" },
        { status: 400 },
      );
    }

    const created = repository.attempts.create(parsed.data);
    return NextResponse.json(
      {
        attempt: {
          ...created,
          startOffsetSeconds: Number.isFinite(startOffsetSeconds)
            ? startOffsetSeconds
            : 0,
          calibratedLatencyMs: Number.isFinite(calibratedLatencyMs)
            ? calibratedLatencyMs
            : 0,
          sampleRate:
            Number.isFinite(sampleRate) && sampleRate > 0
              ? Math.round(sampleRate)
              : 48000,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save recorded take";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
