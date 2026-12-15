import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getServerAssetStore } from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.attempts.getById(id);
  if (!existing) {
    return NextResponse.json({ error: "Attempt not found" }, { status: 404 });
  }

  if (existing.recording_path) {
    const assetStore = getServerAssetStore();
    await assetStore.delete(existing.recording_path).catch(() => undefined);
  }
  repository.attempts.delete(id);
  return NextResponse.json({ deleted: true, id });
}
