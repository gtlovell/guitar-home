import { NextResponse } from "next/server";
import {
  getConfiguredMlWorkerUrl,
  setConfiguredMlWorkerUrl,
} from "@/server/storage/assets";

export const dynamic = "force-dynamic";

export async function GET() {
  const url = await getConfiguredMlWorkerUrl();
  return NextResponse.json({ url });
}

export async function PUT(request: Request) {
  try {
    const body = (await request.json()) as { url?: string };
    if (typeof body.url !== "string" || body.url.trim().length === 0) {
      return NextResponse.json(
        { error: "Please provide a valid http:// or https:// worker URL" },
        { status: 400 },
      );
    }
    const saved = await setConfiguredMlWorkerUrl(body.url);
    return NextResponse.json({ url: saved });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to save ML worker URL",
      },
      { status: 400 },
    );
  }
}
