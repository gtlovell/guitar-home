import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { toUtcDateKey } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { loadStudioProgressSnapshot } from "@/server/storage/progress-data";

export const dynamic = "force-dynamic";

const TodaySessionActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start"),
  }),
  z.object({
    action: z.literal("toggle_block"),
    blockId: z.string().min(1),
    completed: z.boolean(),
  }),
  z.object({
    action: z.literal("finish"),
    notes: z.string().nullable().optional(),
    loggedMinutes: z.number().finite().positive().max(240).optional(),
  }),
]);

export async function POST(request: Request) {
  try {
    const raw: unknown = await request.json();
    const parsed = TodaySessionActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid session action" },
        { status: 400 },
      );
    }

    const { adapter, repository } = await getServerStorage();
    const nowIso = new Date().toISOString();
    const todayDate = toUtcDateKey(nowIso);

    adapter.transaction(() => {
      const sessions = repository.practiceSessions.list();
      let todaySession =
        sessions.find((s) => toUtcDateKey(s.started_at) === todayDate) ?? null;

      if (!todaySession) {
        todaySession = repository.practiceSessions.create({
          id: `session-${crypto.randomUUID()}`,
          started_at: nowIso,
          ended_at: null,
          plan_json: {
            source: "m8-today-plan",
            completedBlockIds: [],
          },
          notes: null,
        });
      }

      const payload = parsed.data;
      if (payload.action === "start") {
        if (todaySession.ended_at !== null) {
          repository.practiceSessions.update({
            ...todaySession,
            ended_at: null,
          });
        }
        return;
      }

      if (payload.action === "toggle_block") {
        const existingIds = Array.isArray(
          todaySession.plan_json?.completedBlockIds,
        )
          ? (todaySession.plan_json.completedBlockIds as unknown[]).filter(
              (v): v is string => typeof v === "string",
            )
          : [];
        const nextSet = new Set(existingIds);
        if (payload.completed) {
          nextSet.add(payload.blockId);
        } else {
          nextSet.delete(payload.blockId);
        }
        repository.practiceSessions.update({
          ...todaySession,
          plan_json: {
            ...todaySession.plan_json,
            source: todaySession.plan_json?.source ?? "m8-today-plan",
            completedBlockIds: Array.from(nextSet),
          },
        });
        return;
      }

      if (payload.action === "finish") {
        repository.practiceSessions.update({
          ...todaySession,
          ended_at: nowIso,
          notes:
            payload.notes !== undefined
              ? payload.notes
              : todaySession.notes,
          plan_json: {
            ...todaySession.plan_json,
            ...(payload.loggedMinutes !== undefined
              ? { loggedMinutes: payload.loggedMinutes }
              : {}),
          },
        });
      }
    });

    const snapshot = loadStudioProgressSnapshot(repository, nowIso);
    return NextResponse.json({
      plan: snapshot.daily.plan,
      summary: snapshot.daily.summary,
      consistency: snapshot.analytics.consistency,
      activeSession: snapshot.todaySession,
      reviewQueue: snapshot.reviewQueue,
      latestCoachReview: snapshot.latestCoachReview,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update today session";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
