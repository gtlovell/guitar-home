import { NextResponse } from "next/server";
import {
  buildLessonExportSlug,
  exportLessonToTabPdf,
  serializeGlessonDocument,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { loadLessonRecord } from "@/server/storage/lessons";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const format = (searchParams.get("format") || "glesson").toLowerCase();

  const ctx = await getServerStorage();
  const record = loadLessonRecord(ctx, id);
  if (!record) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }

  const slug = buildLessonExportSlug(record.lesson.title);

  if (format === "glesson" || format === "json") {
    const json = serializeGlessonDocument(record.lesson);
    return new NextResponse(json, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${slug}.glesson"`,
        "Cache-Control": "no-store",
      },
    });
  }

  if (format === "pdf") {
    const pdfBytes = exportLessonToTabPdf(record.lesson);
    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${slug}-tab.pdf"`,
        "Content-Length": String(pdfBytes.byteLength),
        "Cache-Control": "no-store",
      },
    });
  }

  return NextResponse.json(
    { error: `Unsupported export format "${format}". Use "glesson" or "pdf".` },
    { status: 400 },
  );
}
