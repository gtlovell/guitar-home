import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AttemptSchema,
  AttemptScoreSchema,
  DrillSchema,
  DrillTypeSchema,
  NoteResultSchema,
  SkillSnapshotSchema,
  TargetTypeSchema,
  buildSkillSnapshots,
  scheduleReviewItem,
  toUtcDateKey,
  type Attempt,
  type AttemptScore,
  type Drill,
  type NoteResult,
  type ReviewItem,
  type SkillSnapshot,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getServerAssetStore } from "@/server/storage/assets";
import { upsertReviewItemForScore } from "@/server/storage/progress-data";

export const dynamic = "force-dynamic";

const JsonAttemptPayloadSchema = z.object({
  id: z.string().min(1).optional(),
  session_id: z.string().min(1).optional(),
  target_type: TargetTypeSchema,
  target_id: z.string().min(1),
  tempo: z.number().finite().positive().default(108),
  speed: z.number().finite().min(0.25).max(1.0).default(1.0),
  recording_path: z.string().nullable().optional(),
  drill: z
    .object({
      id: z.string().min(1).optional(),
      type: DrillTypeSchema,
      settings_json: z.record(z.string(), z.unknown()),
    })
    .optional(),
  score: AttemptScoreSchema.omit({ attempt_id: true }).optional(),
  note_results: z
    .array(
      NoteResultSchema.omit({ id: true, attempt_id: true }).extend({
        id: z.string().min(1).optional(),
      }),
    )
    .optional(),
  session_notes: z.string().nullable().optional(),
  plan_json: z.record(z.string(), z.unknown()).optional(),
  created_at: z.string().min(1).optional(),
});

function ensurePracticeSession(
  repository: Awaited<ReturnType<typeof getServerStorage>>["repository"],
  requestedSessionId: string | undefined,
  source: string,
  planExtra?: Record<string, unknown>,
  notes?: string | null,
  referenceIso: string = new Date().toISOString(),
): string {
  if (requestedSessionId && repository.practiceSessions.getById(requestedSessionId)) {
    return requestedSessionId;
  }
  const targetDate = toUtcDateKey(referenceIso);
  const existingSessions = repository.practiceSessions.list();
  const openTodaySession = existingSessions.find(
    (s) => s.ended_at === null && toUtcDateKey(s.started_at) === targetDate,
  );
  if (openTodaySession) {
    return openTodaySession.id;
  }
  const createdSession = repository.practiceSessions.create({
    id: `session-${crypto.randomUUID()}`,
    started_at: referenceIso,
    ended_at: null,
    plan_json: { source, ...(planExtra ?? {}) },
    notes: notes ?? null,
  });
  return createdSession.id;
}

function enrichAttempts(
  repository: Awaited<ReturnType<typeof getServerStorage>>["repository"],
  attempts: readonly Attempt[],
) {
  const drillsById = new Map<string, Drill>();
  for (const d of repository.drills.list()) {
    drillsById.set(d.id, d);
  }

  return attempts.map((attempt) => {
    const score = repository.attemptScores.getByAttemptId(attempt.id);
    const noteResults = repository.noteResults.listByAttempt(attempt.id);
    const drill =
      attempt.target_type === "drill"
        ? drillsById.get(attempt.target_id) ?? null
        : null;
    return {
      ...attempt,
      score,
      noteResults,
      drill,
    };
  });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const targetTypeRaw = searchParams.get("targetType");
  const targetId = searchParams.get("targetId");
  const limitParam = Number(searchParams.get("limit") ?? 50);
  const limit = Number.isFinite(limitParam)
    ? Math.max(1, Math.min(200, Math.round(limitParam)))
    : 50;

  const { repository } = await getServerStorage();

  if (targetTypeRaw && targetId) {
    const parsedType = TargetTypeSchema.safeParse(targetTypeRaw);
    if (!parsedType.success) {
      return NextResponse.json(
        { error: "Invalid targetType query parameter" },
        { status: 400 },
      );
    }
    const attempts = repository.attempts
      .listByTarget(parsedType.data, targetId)
      .slice(0, limit);
    const assetStore = getServerAssetStore();
    const baseEnriched = enrichAttempts(repository, attempts);

    const enriched = await Promise.all(
      baseEnriched.map(async (attempt) => {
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

  // List across sessions, optionally filtered by targetType (e.g. ?targetType=drill)
  let parsedFilterType: Attempt["target_type"] | null = null;
  if (targetTypeRaw) {
    const parsedType = TargetTypeSchema.safeParse(targetTypeRaw);
    if (!parsedType.success) {
      return NextResponse.json(
        { error: "Invalid targetType query parameter" },
        { status: 400 },
      );
    }
    parsedFilterType = parsedType.data;
  }

  const sessions = repository.practiceSessions.list();
  const allAttempts = sessions
    .flatMap((s) => repository.attempts.listBySession(s.id))
    .filter((a) => (parsedFilterType ? a.target_type === parsedFilterType : true))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit);

  return NextResponse.json({
    attempts: enrichAttempts(repository, allAttempts),
  });
}

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    const { adapter, repository } = await getServerStorage();

    // Branch A: Structured JSON scored attempt persistence (drills & scored lesson takes)
    if (contentType.includes("application/json")) {
      const rawBody: unknown = await request.json();
      const parsed = JsonAttemptPayloadSchema.safeParse(rawBody);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ??
              "Invalid scored attempt payload",
          },
          { status: 400 },
        );
      }

      const payload = parsed.data;
      const attemptId = payload.id ?? `attempt-${crypto.randomUUID()}`;
      const nowIso = payload.created_at ?? new Date().toISOString();
      const todayDate = toUtcDateKey(nowIso);

      const persisted = adapter.transaction(() => {
        const sessionId = ensurePracticeSession(
          repository,
          payload.session_id,
          payload.target_type === "drill" ? "m6-technique-drills" : "m6-scored-take",
          payload.plan_json,
          payload.session_notes,
          nowIso,
        );

        let persistedDrill: Drill | null = null;
        if (payload.drill) {
          const drillObj = DrillSchema.parse({
            id: payload.drill.id ?? payload.target_id,
            type: payload.drill.type,
            settings_json: payload.drill.settings_json,
          });
          if (repository.drills.getById(drillObj.id)) {
            persistedDrill = repository.drills.update(drillObj);
          } else {
            persistedDrill = repository.drills.create(drillObj);
          }
        }

        const attempt = repository.attempts.create(
          AttemptSchema.parse({
            id: attemptId,
            session_id: sessionId,
            target_type: payload.target_type,
            target_id: payload.target_id,
            tempo: payload.tempo,
            speed: payload.speed,
            recording_path: payload.recording_path ?? null,
            created_at: nowIso,
          }),
        );

        const createdNoteResults: NoteResult[] = [];
        if (payload.note_results && payload.note_results.length > 0) {
          for (let i = 0; i < payload.note_results.length; i += 1) {
            const nrInput = payload.note_results[i]!;
            const createdNr = repository.noteResults.create(
              NoteResultSchema.parse({
                ...nrInput,
                id: nrInput.id ?? `${attemptId}-nr-${i + 1}`,
                attempt_id: attemptId,
              }),
            );
            createdNoteResults.push(createdNr);
          }
        }

        let createdScore: AttemptScore | null = null;
        let updatedReviewItem: ReviewItem | null = null;
        const createdSnapshots: SkillSnapshot[] = [];

        if (payload.score) {
          createdScore = repository.attemptScores.create(
            AttemptScoreSchema.parse({
              ...payload.score,
              attempt_id: attemptId,
            }),
          );

          const snapPoints = buildSkillSnapshots(createdScore);
          for (const pt of snapPoints) {
            const snap = repository.skillSnapshots.create(
              SkillSnapshotSchema.parse({
                id: `snap-${crypto.randomUUID()}`,
                date: todayDate,
                skill: pt.skill,
                value: pt.value,
              }),
            );
            createdSnapshots.push(snap);
          }

          updatedReviewItem = upsertReviewItemForScore(repository, {
            targetType: payload.target_type,
            targetId: payload.target_id,
            overallScore: createdScore.overall,
            reviewedAtIso: nowIso,
            scheduleFn: scheduleReviewItem,
          });
        }

        return {
          attempt,
          drill: persistedDrill,
          score: createdScore,
          noteResults: createdNoteResults,
          skillSnapshots: createdSnapshots,
          reviewItem: updatedReviewItem,
        };
      });

      return NextResponse.json(
        {
          attempt: {
            ...persisted.attempt,
            score: persisted.score,
            noteResults: persisted.noteResults,
            drill: persisted.drill,
          },
          skillSnapshots: persisted.skillSnapshots,
          reviewItem: persisted.reviewItem,
        },
        { status: 201 },
      );
    }

    // Branch B: Multipart WAV upload (M1 dry-DI take recording + optional M6 scoring fields)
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
    const requestedSessionId = String(formData.get("session_id") ?? "").trim() || undefined;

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

    const rawScoreJson = formData.get("score_json");
    const rawNoteResultsJson = formData.get("note_results_json");
    const rawDrillJson = formData.get("drill_json");
    const nowIso = new Date().toISOString();
    const todayDate = nowIso.slice(0, 10);

    try {
      const persisted = adapter.transaction(() => {
        const sessionId = ensurePracticeSession(
          repository,
          requestedSessionId,
          targetTypeParsed.data === "drill" ? "m6-di-drill" : "m1-di-recording",
        );

        let persistedDrill: Drill | null = null;
        if (typeof rawDrillJson === "string" && rawDrillJson.trim()) {
          const dParsed = DrillSchema.parse(JSON.parse(rawDrillJson));
          persistedDrill = repository.drills.getById(dParsed.id)
            ? repository.drills.update(dParsed)
            : repository.drills.create(dParsed);
        }

        const created = repository.attempts.create(
          AttemptSchema.parse({
            id: attemptId,
            session_id: sessionId,
            target_type: targetTypeParsed.data,
            target_id: targetId,
            tempo: Number.isFinite(tempo) && tempo > 0 ? tempo : 108,
            speed: Number.isFinite(speed)
              ? Math.max(0.25, Math.min(1.0, speed))
              : 1.0,
            recording_path: recordingPath,
            created_at: nowIso,
          }),
        );

        const createdNoteResults: NoteResult[] = [];
        if (typeof rawNoteResultsJson === "string" && rawNoteResultsJson.trim()) {
          const list = JSON.parse(rawNoteResultsJson) as Array<Record<string, unknown>>;
          for (let i = 0; i < list.length; i += 1) {
            const nr = repository.noteResults.create(
              NoteResultSchema.parse({
                ...list[i],
                id: (list[i]?.id as string | undefined) ?? `${attemptId}-nr-${i + 1}`,
                attempt_id: attemptId,
              }),
            );
            createdNoteResults.push(nr);
          }
        }

        let createdScore: AttemptScore | null = null;
        let updatedReviewItem: ReviewItem | null = null;
        if (typeof rawScoreJson === "string" && rawScoreJson.trim()) {
          createdScore = repository.attemptScores.create(
            AttemptScoreSchema.parse({
              ...(JSON.parse(rawScoreJson) as Record<string, unknown>),
              attempt_id: attemptId,
            }),
          );
          for (const pt of buildSkillSnapshots(createdScore)) {
            repository.skillSnapshots.create(
              SkillSnapshotSchema.parse({
                id: `snap-${crypto.randomUUID()}`,
                date: todayDate,
                skill: pt.skill,
                value: pt.value,
              }),
            );
          }
          updatedReviewItem = upsertReviewItemForScore(repository, {
            targetType: targetTypeParsed.data,
            targetId,
            overallScore: createdScore.overall,
            reviewedAtIso: nowIso,
            scheduleFn: scheduleReviewItem,
          });
        }

        return {
          attempt: created,
          score: createdScore,
          noteResults: createdNoteResults,
          drill: persistedDrill,
          reviewItem: updatedReviewItem,
        };
      });

      return NextResponse.json(
        {
          attempt: {
            ...persisted.attempt,
            score: persisted.score,
            noteResults: persisted.noteResults,
            drill: persisted.drill,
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
          reviewItem: persisted.reviewItem,
        },
        { status: 201 },
      );
    } catch (err) {
      await assetStore.delete(recordingPath).catch(() => undefined);
      throw err;
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save recorded take";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
