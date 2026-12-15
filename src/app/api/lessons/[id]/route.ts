import { NextResponse } from "next/server";
import {
  LessonDocumentSchema,
  createEditHistory,
  normalizeEditHistory,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  DEMO_LESSON_ID,
  createStudioDemoLessonDocument,
  deleteLessonRecord,
  loadLessonRecord,
  saveLessonRecord,
} from "@/server/storage/lessons";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const ctx = await getServerStorage();
  const record = loadLessonRecord(ctx, id);
  if (!record) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }
  return NextResponse.json(record);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const ctx = await getServerStorage();
    const body = (await request.json()) as {
      lesson?: unknown;
      history?: unknown;
      resetDemo?: boolean;
    };

    if (body.resetDemo && id === DEMO_LESSON_ID) {
      const resetDoc = createStudioDemoLessonDocument();
      const saved = saveLessonRecord(ctx, resetDoc, createEditHistory());
      return NextResponse.json(saved);
    }

    const parsedLesson = LessonDocumentSchema.safeParse(body.lesson);
    if (!parsedLesson.success) {
      return NextResponse.json(
        {
          error: "Invalid LessonDocument payload",
          details: parsedLesson.error.flatten(),
        },
        { status: 400 },
      );
    }

    if (parsedLesson.data.id !== id) {
      return NextResponse.json(
        { error: "Lesson ID in body does not match URL parameter" },
        { status: 400 },
      );
    }

    const existing = loadLessonRecord(ctx, id);
    const nextHistory =
      body.history !== undefined
        ? normalizeEditHistory(body.history)
        : existing?.history ?? createEditHistory();

    const saved = saveLessonRecord(ctx, parsedLesson.data, nextHistory);
    return NextResponse.json(saved);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to save lesson",
      },
      { status: 500 },
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const ctx = await getServerStorage();
  const deleted = deleteLessonRecord(ctx, id);
  if (!deleted) {
    return NextResponse.json(
      { error: "Lesson not found or cannot delete built-in demo lesson" },
      { status: 404 },
    );
  }
  return NextResponse.json({ deleted: true, id });
}
