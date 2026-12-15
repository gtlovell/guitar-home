import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  getMimeTypeForAudioPath,
  getServerAssetStore,
} from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const song = repository.songs.getById(id);
  if (!song) {
    return NextResponse.json({ error: "Song not found" }, { status: 404 });
  }

  const assetStore = getServerAssetStore();
  const asset = await assetStore.get(song.file_path);
  if (!asset) {
    return NextResponse.json({ error: "Audio file missing" }, { status: 404 });
  }

  const contentType =
    asset.metadata.contentType || getMimeTypeForAudioPath(song.file_path);
  const totalBytes = asset.data.byteLength;
  const rangeHeader = request.headers.get("range");

  if (rangeHeader && rangeHeader.startsWith("bytes=")) {
    const [startStr = "", endStr = ""] = rangeHeader.replace("bytes=", "").split("-");
    const start = Number.parseInt(startStr, 10);
    const end = endStr ? Number.parseInt(endStr, 10) : totalBytes - 1;
    if (
      !Number.isNaN(start) &&
      !Number.isNaN(end) &&
      start >= 0 &&
      end >= start &&
      end < totalBytes
    ) {
      const slice = asset.data.subarray(start, end + 1);
      return new NextResponse(Buffer.from(slice), {
        status: 206,
        headers: {
          "Content-Type": contentType,
          "Content-Range": `bytes ${start}-${end}/${totalBytes}`,
          "Content-Length": String(slice.byteLength),
          "Accept-Ranges": "bytes",
          "Cross-Origin-Resource-Policy": "same-origin",
          "Cache-Control": "private, max-age=3600",
        },
      });
    }
  }

  return new NextResponse(Buffer.from(asset.data), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(totalBytes),
      "Accept-Ranges": "bytes",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
