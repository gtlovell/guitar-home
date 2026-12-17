import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { importExternalTabFile } from "@/server/tab/importer";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    const ctx = await getServerStorage();

    if (contentType.includes("application/json")) {
      const body = (await request.json()) as {
        asciiText?: string;
        title?: string;
        songId?: string | null;
        fileName?: string;
      };
      if (typeof body.asciiText !== "string" || body.asciiText.trim().length === 0) {
        return NextResponse.json(
          { error: "Provide non-empty 'asciiText' to import ASCII tablature." },
          { status: 400 },
        );
      }
      const bytes = new TextEncoder().encode(body.asciiText);
      const imported = await importExternalTabFile(ctx, {
        fileName: body.fileName?.trim() || "pasted-tab.txt",
        bytes,
        songId: body.songId ?? null,
        titleOverride: body.title,
      });
      return NextResponse.json(imported, { status: 201 });
    }

    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing tab file upload (.gp, .gp5, .gpx, .xml, .musicxml, .txt, .tab)." },
        { status: 400 },
      );
    }

    const songIdRaw = String(formData.get("songId") ?? "").trim();
    const titleRaw = String(formData.get("title") ?? "").trim();
    const bytes = new Uint8Array(await file.arrayBuffer());

    const imported = await importExternalTabFile(ctx, {
      fileName: file.name,
      bytes,
      songId: songIdRaw.length > 0 ? songIdRaw : null,
      titleOverride: titleRaw.length > 0 ? titleRaw : undefined,
    });

    return NextResponse.json(imported, { status: 201 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to import external tab file";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
