import { NextResponse } from "next/server";
import {
  getAudioDetectionSettings,
  setAudioDetectionSettings,
} from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await getAudioDetectionSettings();
  return NextResponse.json({ settings });
}

export async function PATCH(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    noiseGateDb?: unknown;
  };
  if (
    typeof body.noiseGateDb !== "number" ||
    !Number.isFinite(body.noiseGateDb)
  ) {
    return NextResponse.json(
      { error: "noiseGateDb must be a finite number" },
      { status: 400 },
    );
  }
  const settings = await setAudioDetectionSettings({
    noiseGateDb: body.noiseGateDb,
  });
  return NextResponse.json({ settings });
}
