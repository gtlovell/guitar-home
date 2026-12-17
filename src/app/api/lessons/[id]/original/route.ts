import { NextResponse } from "next/server";
import { getServerAssetStore } from "@/server/storage/assets";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

/**
 * Returns the preserved raw original GP / MusicXML / ASCII tab file uploaded on import
 * so no source metadata is ever lost.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const ctx = await getServerStorage();
  const lessonRow = ctx.repository.lessons.getById(id);
  const tabId = lessonRow?.tab_id ?? `tab-${id}`;
  const tabRow = ctx.repository.tabs.getById(tabId);

  if (!tabRow || !tabRow.file_path) {
    return NextResponse.json(
      { error: "No original imported tab file preserved for this lesson" },
      { status: 404 },
    );
  }

  const assetStore = getServerAssetStore();
  const asset = await assetStore.get(tabRow.file_path);
  if (!asset) {
    return NextResponse.json(
      { error: "Preserved original tab file is missing from asset store" },
      { status: 404 },
    );
  }

  const originalName =
    asset.metadata.custom?.originalFileName || `original-${id}.${tabRow.format}`;

  return new NextResponse(Buffer.from(asset.data), {
    status: 200,
    headers: {
      "Content-Type": asset.metadata.contentType || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${originalName.replace(/"/g, "")}"`,
      "Cache-Control": "no-store",
    },
  });
}
