import { NextResponse } from "next/server";
import {
  listBackingProviders,
  listRiffBackingTracks,
} from "@/server/backing";

export const dynamic = "force-dynamic";

export async function GET() {
  const [backingTracks, providers] = await Promise.all([
    listRiffBackingTracks(),
    listBackingProviders(),
  ]);

  return NextResponse.json({
    backingTracks,
    providers,
  });
}
