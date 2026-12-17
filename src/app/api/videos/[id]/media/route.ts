import { NextResponse } from "next/server";
import {
  getMimeTypeForVideoPath,
  getServerAssetStore,
} from "@/server/storage/assets";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

/**
 * Streams a persisted local `VideoRecording` blob with HTTP Range (206 Partial Content)
 * support so HTML5 `<video>` scrubbing, 50%–100% speed changes, and A/B loop seeks
 * stay fast and frame-accurate across browsers.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const video = repository.videoRecordings.getById(id);
  if (!video) {
    return NextResponse.json(
      { error: "Video recording not found" },
      { status: 404 },
    );
  }

  const assetStore = getServerAssetStore();
  const asset = await assetStore.get(video.file_path);
  if (!asset) {
    return NextResponse.json(
      { error: "Video media blob missing from local asset store" },
      { status: 404 },
    );
  }

  const totalBytes = asset.data.byteLength;
  const mimeType =
    asset.metadata.contentType || getMimeTypeForVideoPath(video.file_path);
  const rangeHeader = request.headers.get("range");

  if (rangeHeader) {
    const match = rangeHeader.match(/bytes=(\d*)-(\d*)/i);
    if (match) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2]
        ? Math.min(totalBytes - 1, Number.parseInt(match[2], 10))
        : totalBytes - 1;

      if (
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start < 0 ||
        start >= totalBytes ||
        end < start
      ) {
        return new NextResponse(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${totalBytes}` },
        });
      }

      const slice = asset.data.subarray(start, end + 1);
      return new NextResponse(Buffer.from(slice), {
        status: 206,
        headers: {
          "Content-Type": mimeType,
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
      "Content-Type": mimeType,
      "Content-Length": String(totalBytes),
      "Accept-Ranges": "bytes",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
