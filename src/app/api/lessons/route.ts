import { NextResponse } from "next/server";
import { LessonDocumentSchema, createEditHistory } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  createLessonForSong,
  listLessonRecords,
  saveLessonRecord,
} from "@/server/storage/lessons";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const songId = url.searchParams.get("songId");
  const includeDemo = url.searchParams.get("includeDemo") !== "false";

  const ctx = await getServerStorage();
  const records = listLessonRecords(ctx, { songId, includeDemo });
  return NextResponse.json({
    lessons: records.map((rec) => ({
      lesson: rec.lesson,
      history: rec.history,
      isDemo: rec.isDemo,
    })),
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      songId?: string;
      title?: string;
      lesson?: unknown;
    };
    const ctx = await getServerStorage();

    if (body.lesson) {
      const parsed = LessonDocumentSchema.safeParse(body.lesson);
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid LessonDocument payload", details: parsed.error.flatten() },
          { status: 400 },
        );
      }
      const saved = saveLessonRecord(ctx, parsed.data, createEditHistory());
      return NextResponse.json(saved, { status: 201 });
    }

    if (typeof body.songId === "string" && body.songId.trim().length > 0) {
      const created = createLessonForSong(ctx, body.songId.trim(), body.title);
      if (!created) {
        return NextResponse.json(
          { error: `Song ${body.songId} not found` },
          { status: 404 },
        );
      }
      return NextResponse.json(created, { status: 201 });
    }

    return NextResponse.json(
      { error: "Provide either 'songId' or a valid 'lesson' LessonDocument" },
      { status: 400 },
    );
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to create lesson",
      },
      { status: 500 },
    );
  }
}
