import { NextResponse } from "next/server";
import { DeviceProfileSchema } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import {
  getActiveDeviceProfileId,
  setActiveDeviceProfileId,
} from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.deviceProfiles.getById(id);
  if (!existing) {
    return NextResponse.json(
      { error: "DeviceProfile not found" },
      { status: 404 },
    );
  }

  const body = (await request.json()) as {
    input_device?: string;
    channel?: number;
    input_latency_ms?: number;
    output_latency_ms?: number;
    setActive?: boolean;
  };

  const parsed = DeviceProfileSchema.safeParse({
    ...existing,
    input_device:
      typeof body.input_device === "string"
        ? body.input_device.trim()
        : existing.input_device,
    channel:
      body.channel !== undefined ? Number(body.channel) : existing.channel,
    input_latency_ms:
      body.input_latency_ms !== undefined
        ? Number(body.input_latency_ms)
        : existing.input_latency_ms,
    output_latency_ms:
      body.output_latency_ms !== undefined
        ? Number(body.output_latency_ms)
        : existing.output_latency_ms,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid DeviceProfile" },
      { status: 400 },
    );
  }

  const updated = repository.deviceProfiles.update(parsed.data);
  if (body.setActive) {
    await setActiveDeviceProfileId(updated.id);
  }

  return NextResponse.json({
    profile: updated,
    activeProfileId: await getActiveDeviceProfileId(),
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const { repository } = await getServerStorage();
  const existing = repository.deviceProfiles.getById(id);
  if (!existing) {
    return NextResponse.json(
      { error: "DeviceProfile not found" },
      { status: 404 },
    );
  }

  repository.deviceProfiles.delete(id);
  const currentActive = await getActiveDeviceProfileId();
  if (currentActive === id) {
    const remaining = repository.deviceProfiles.list();
    await setActiveDeviceProfileId(remaining[0]?.id ?? null);
  }

  return NextResponse.json({
    deleted: true,
    id,
    activeProfileId: await getActiveDeviceProfileId(),
  });
}
