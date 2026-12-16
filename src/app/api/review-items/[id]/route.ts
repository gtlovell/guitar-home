import { NextResponse } from "next/server";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.reviewItems.getById(id);
  if (!existing) {
    return NextResponse.json(
      { error: "ReviewItem not found" },
      { status: 404 },
    );
  }
  repository.reviewItems.delete(id);
  return NextResponse.json({ deleted: true, id });
}
