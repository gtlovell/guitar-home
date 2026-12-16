import { NextResponse } from "next/server";
import { z } from "zod";
import {
  DEFAULT_REVIEW_EASE,
  ReviewItemSchema,
  TargetTypeSchema,
  buildReviewItemId,
  scheduleReviewItem,
  sortReviewQueue,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

const UpsertReviewPayloadSchema = z.object({
  id: z.string().min(1).optional(),
  target_type: TargetTypeSchema,
  target_id: z.string().min(1),
  score: z.number().finite().min(0).max(100).optional(),
  due_at: z.string().min(1).optional(),
  interval: z.number().finite().nonnegative().optional(),
  ease: z.number().finite().min(1.0).optional(),
  reviewed_at: z.string().min(1).optional(),
});

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const dueOnly = searchParams.get("dueOnly") === "true";
  const nowIso = new Date().toISOString();

  const { repository } = await getServerStorage();
  const items = repository.reviewItems.list();
  const sorted = sortReviewQueue(items, nowIso);
  const filtered = dueOnly ? sorted.filter((r) => r.isDue) : sorted;

  return NextResponse.json({
    reviewItems: filtered,
    totalCount: sorted.length,
    dueCount: sorted.filter((r) => r.isDue).length,
  });
}

export async function POST(request: Request) {
  try {
    const raw: unknown = await request.json();
    const parsed = UpsertReviewPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid review item payload" },
        { status: 400 },
      );
    }

    const payload = parsed.data;
    const { repository } = await getServerStorage();
    const nowIso = payload.reviewed_at ?? new Date().toISOString();
    const existing =
      (payload.id ? repository.reviewItems.getById(payload.id) : null) ??
      repository.reviewItems.getByTarget(payload.target_type, payload.target_id);

    if (payload.score !== undefined) {
      const scheduled = scheduleReviewItem(existing, payload.score, {
        id: payload.id,
        targetType: payload.target_type,
        targetId: payload.target_id,
        reviewedAtIso: nowIso,
      });
      const itemToSave =
        payload.due_at !== undefined
          ? ReviewItemSchema.parse({ ...scheduled.item, due_at: payload.due_at })
          : scheduled.item;
      const saved = existing
        ? repository.reviewItems.update(itemToSave)
        : repository.reviewItems.create(itemToSave);

      return NextResponse.json(
        { reviewItem: saved, schedule: scheduled },
        { status: existing ? 200 : 201 },
      );
    }

    const directItem = ReviewItemSchema.parse({
      id:
        existing?.id ??
        payload.id ??
        buildReviewItemId(payload.target_type, payload.target_id),
      target_type: payload.target_type,
      target_id: payload.target_id,
      due_at: payload.due_at ?? nowIso,
      interval: payload.interval ?? existing?.interval ?? 0,
      ease: payload.ease ?? existing?.ease ?? DEFAULT_REVIEW_EASE,
      last_score: existing?.last_score ?? null,
    });

    const saved = existing
      ? repository.reviewItems.update(directItem)
      : repository.reviewItems.create(directItem);

    return NextResponse.json(
      { reviewItem: saved },
      { status: existing ? 200 : 201 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save review item";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
