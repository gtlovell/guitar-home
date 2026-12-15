import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getServerAssetStore } from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const attempt = repository.attempts.getById(id);
  if (!attempt || !attempt.recording_path) {
    return NextResponse.json(
      { error: "Attempt recording not found" },
      { status: 404 },
    );
  }

  const assetStore = getServerAssetStore();
  const asset = await assetStore.get(attempt.recording_path);
  if (!asset) {
    return NextResponse.json(
      { error: "Recording file missing" },
      { status: 404 },
    );
  }

  return new NextResponse(Buffer.from(asset.data), {
    status: 200,
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(asset.data.byteLength),
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
