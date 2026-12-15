import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { DeviceProfileSchema } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  getActiveDeviceProfileId,
  setActiveDeviceProfileId,
} from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET() {
  const { repository } = await getServerStorage();
  const profiles = repository.deviceProfiles.list();
  let activeProfileId = await getActiveDeviceProfileId();

  if (activeProfileId && !profiles.some((p) => p.id === activeProfileId)) {
    activeProfileId = null;
  }
  if (!activeProfileId && profiles[0]) {
    activeProfileId = profiles[0].id;
  }

  return NextResponse.json({
    profiles,
    activeProfileId,
  });
}

export async function POST(request: Request) {
  const { repository } = await getServerStorage();
  const body = (await request.json()) as {
    id?: string;
    input_device?: string;
    channel?: number;
    input_latency_ms?: number;
    output_latency_ms?: number;
    setActive?: boolean;
  };

  const id =
    typeof body.id === "string" && body.id.trim().length > 0
      ? body.id.trim()
      : `dev-${crypto.randomUUID()}`;

  const parsed = DeviceProfileSchema.safeParse({
    id,
    input_device:
      typeof body.input_device === "string" ? body.input_device.trim() : "",
    channel: Number(body.channel ?? 0),
    input_latency_ms: Number(body.input_latency_ms ?? 0),
    output_latency_ms: Number(body.output_latency_ms ?? 0),
  });

  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Invalid DeviceProfile payload",
      },
      { status: 400 },
    );
  }

  const existing = repository.deviceProfiles.getById(id);
  const saved = existing
    ? repository.deviceProfiles.update(parsed.data)
    : repository.deviceProfiles.create(parsed.data);

  if (body.setActive !== false) {
    await setActiveDeviceProfileId(saved.id);
  }

  return NextResponse.json(
    {
      profile: saved,
      activeProfileId: body.setActive !== false ? saved.id : await getActiveDeviceProfileId(),
    },
    { status: existing ? 200 : 201 },
  );
}
