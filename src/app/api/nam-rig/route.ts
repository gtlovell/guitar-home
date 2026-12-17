import { NextResponse } from "next/server";
import { NamRigConfigSchema } from "@/core";
import {
  getNamRigSettings,
  resetNamRigSettings,
  setNamRigSettings,
} from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET() {
  const config = await getNamRigSettings();
  return NextResponse.json({ config });
}

export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const current = await getNamRigSettings();
    const candidate = {
      ...current,
      ...body,
    };
    const parsed = NamRigConfigSchema.safeParse(candidate);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid NAM rig settings",
          details: parsed.error.flatten(),
        },
        { status: 400 },
      );
    }
    const config = await setNamRigSettings(parsed.data);
    return NextResponse.json({ config });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to save NAM rig settings",
      },
      { status: 500 },
    );
  }
}

export async function DELETE() {
  const config = await resetNamRigSettings();
  return NextResponse.json({ config });
}
