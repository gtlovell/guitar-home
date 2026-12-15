import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  getMimeTypeForAudioPath,
  getServerAssetStore,
} from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; stemId: string }> },
) {
  const { id, stemId } = await context.params;
  const { repository } = await getServerStorage();
  const stem = repository.stems.getById(stemId);
  if (!stem || stem.song_id !== id) {
    return NextResponse.json({ error: "Stem not found" }, { status: 404 });
  }

  const assetStore = getServerAssetStore();
  const asset = await assetStore.get(stem.file_path);
  if (!asset) {
    return NextResponse.json(
      { error: "Stem audio file is missing from local storage" },
      { status: 404 },
    );
  }

  const copy = new Uint8Array(asset.data.byteLength);
  copy.set(asset.data);
  const mime =
    asset.metadata.contentType || getMimeTypeForAudioPath(stem.file_path);

  return new Response(copy, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(copy.byteLength),
      "Cache-Control": "no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
