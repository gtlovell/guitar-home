import { NextResponse } from "next/server";
import { JamChannelIdSchema } from "@/core";
import {
  hydrateRiffBackingTrack,
  renderSavedBackingMixdownWav,
} from "@/server/backing";
import { getServerAssetStore } from "@/server/storage/assets";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const channelParam = searchParams.get("channel") ?? "mixdown";
  const nudgeParam = searchParams.get("nudgeMs");
  const download = searchParams.get("download") === "1";

  if (channelParam === "mixdown") {
    const nudgeNum =
      nudgeParam !== null && nudgeParam.trim() !== ""
        ? Number(nudgeParam)
        : undefined;
    const rendered = await renderSavedBackingMixdownWav(
      id,
      nudgeNum !== undefined && Number.isFinite(nudgeNum) ? nudgeNum : undefined,
    );
    if (!rendered) {
      return NextResponse.json({ error: "Backing track not found" }, { status: 404 });
    }
    const headers: Record<string, string> = {
      "Content-Type": "audio/wav",
      "Content-Length": String(rendered.wavBytes.byteLength),
      "Cache-Control": "no-store",
    };
    if (download) {
      headers["Content-Disposition"] = `attachment; filename="${rendered.filename}"`;
    }
    return new NextResponse(Buffer.from(rendered.wavBytes), {
      status: 200,
      headers,
    });
  }

  const parsedChannel = JamChannelIdSchema.safeParse(channelParam);
  if (!parsedChannel.success) {
    return NextResponse.json(
      { error: "Invalid channel query parameter (expected riff, drums, bass, keys, or mixdown)" },
      { status: 400 },
    );
  }

  const { repository } = await getServerStorage();
  const row = repository.backingTracks.getById(id);
  if (!row) {
    return NextResponse.json({ error: "Backing track not found" }, { status: 404 });
  }
  const hydrated = hydrateRiffBackingTrack(row);
  if (!hydrated) {
    return NextResponse.json({ error: "Backing track has no aligned stems" }, { status: 404 });
  }

  const ch = hydrated.channels.find((c) => c.kind === parsedChannel.data);
  if (!ch) {
    return NextResponse.json({ error: `Stem channel ${parsedChannel.data} not found` }, { status: 404 });
  }

  const assetStore = getServerAssetStore();
  const asset = await assetStore.get(ch.file_path);
  if (!asset) {
    return NextResponse.json({ error: "Stem audio file missing from storage" }, { status: 404 });
  }

  return new NextResponse(Buffer.from(asset.data), {
    status: 200,
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(asset.data.byteLength),
      "Cache-Control": "no-store",
    },
  });
}
