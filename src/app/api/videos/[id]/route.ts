import { NextResponse } from "next/server";
import {
  FretboardGeometrySchema,
  OverlayLayerVisibilitySchema,
  VideoOverlayDataSchema,
  parseVideoOverlayData,
} from "@/core";
import { getServerAssetStore } from "@/server/storage/assets";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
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
  const attempt = repository.attempts.getById(video.attempt_id);
  return NextResponse.json({
    video: {
      ...video,
      overlays: parseVideoOverlayData(video.overlays_json),
      mediaUrl: `/api/videos/${video.id}/media`,
      audioUrl: attempt?.recording_path
        ? `/api/attempts/${attempt.id}/audio`
        : null,
      attempt,
    },
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const { repository } = await getServerStorage();
    const existing = repository.videoRecordings.getById(id);
    if (!existing) {
      return NextResponse.json(
        { error: "Video recording not found" },
        { status: 404 },
      );
    }

    const body = (await request.json()) as {
      overlays?: unknown;
      fretboard?: unknown;
      defaultVisibility?: unknown;
      videoStartOffsetMs?: number;
    };

    const currentOverlays = parseVideoOverlayData(existing.overlays_json);
    let nextOverlays = currentOverlays;

    if (body.overlays) {
      const parsed = VideoOverlayDataSchema.safeParse(body.overlays);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid overlays payload" },
          { status: 400 },
        );
      }
      nextOverlays = parsed.data;
    } else if (currentOverlays) {
      let nextFretboard = currentOverlays.fretboard;
      if (body.fretboard !== undefined) {
        const parsedFb = FretboardGeometrySchema.safeParse(body.fretboard);
        if (!parsedFb.success) {
          return NextResponse.json(
            { error: "Invalid fretboard calibration geometry" },
            { status: 400 },
          );
        }
        nextFretboard = parsedFb.data;
      }

      let nextVis = currentOverlays.defaultVisibility;
      if (body.defaultVisibility !== undefined) {
        const parsedVis = OverlayLayerVisibilitySchema.safeParse(
          body.defaultVisibility,
        );
        if (!parsedVis.success) {
          return NextResponse.json(
            { error: "Invalid overlay visibility payload" },
            { status: 400 },
          );
        }
        nextVis = parsedVis.data;
      }

      const nextSync =
        typeof body.videoStartOffsetMs === "number" &&
        Number.isFinite(body.videoStartOffsetMs)
          ? {
              ...currentOverlays.sync,
              videoStartOffsetMs: body.videoStartOffsetMs,
            }
          : currentOverlays.sync;

      nextOverlays = VideoOverlayDataSchema.parse({
        ...currentOverlays,
        sync: nextSync,
        fretboard: nextFretboard,
        defaultVisibility: nextVis,
      });
    }

    if (!nextOverlays) {
      return NextResponse.json(
        { error: "No valid overlay structure to update" },
        { status: 400 },
      );
    }

    const updated = repository.videoRecordings.update({
      ...existing,
      overlays_json: nextOverlays as unknown as Record<string, unknown>,
    });
    const attempt = repository.attempts.getById(updated.attempt_id);

    return NextResponse.json({
      video: {
        ...updated,
        overlays: nextOverlays,
        mediaUrl: `/api/videos/${updated.id}/media`,
        audioUrl: attempt?.recording_path
          ? `/api/attempts/${attempt.id}/audio`
          : null,
        attempt,
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to update video recording",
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
  const { repository } = await getServerStorage();
  const existing = repository.videoRecordings.getById(id);
  if (!existing) {
    return NextResponse.json(
      { error: "Video recording not found" },
      { status: 404 },
    );
  }

  repository.videoRecordings.delete(id);
  const assetStore = getServerAssetStore();
  await assetStore.delete(existing.file_path).catch(() => undefined);

  return NextResponse.json({ deleted: true, id });
}
