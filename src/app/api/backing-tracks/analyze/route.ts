import { NextResponse } from "next/server";
import { z } from "zod";
import type { DemoRiffPresetId } from "@/core";
import { ingestAndAnalyzeRiff } from "@/server/backing";

export const dynamic = "force-dynamic";

const DemoAnalyzeSchema = z.object({
  demoPresetId: z.enum(["am_funk_104", "dm_fusion_112", "g_rock_120"]).default("am_funk_104"),
  title: z.string().optional(),
  bpmOverride: z.number().finite().min(40).max(240).optional(),
  stylePrompt: z.string().optional(),
});

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      const titleRaw = formData.get("title");
      const bpmOverrideRaw = formData.get("bpmOverride");
      const stylePromptRaw = formData.get("stylePrompt");

      if (!(file instanceof File) || file.size < 44) {
        return NextResponse.json(
          { error: "Upload a valid PCM WAV audio file for riff analysis." },
          { status: 400 },
        );
      }

      const wavBytes = new Uint8Array(await file.arrayBuffer());
      const bpmNum =
        typeof bpmOverrideRaw === "string" && bpmOverrideRaw.trim() !== ""
          ? Number(bpmOverrideRaw)
          : undefined;

      const result = await ingestAndAnalyzeRiff({
        wavBytes,
        title:
          typeof titleRaw === "string" && titleRaw.trim()
            ? titleRaw.trim()
            : file.name.replace(/\.[^.]+$/, "") || "Recorded Guitar Riff",
        bpmOverride:
          bpmNum !== undefined && Number.isFinite(bpmNum) ? bpmNum : undefined,
        stylePrompt:
          typeof stylePromptRaw === "string" ? stylePromptRaw : undefined,
      });

      return NextResponse.json(result, { status: 201 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = DemoAnalyzeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid riff analysis payload", issues: parsed.error.issues },
        { status: 400 },
      );
    }

    const result = await ingestAndAnalyzeRiff({
      demoPresetId: parsed.data.demoPresetId as DemoRiffPresetId,
      title: parsed.data.title,
      bpmOverride: parsed.data.bpmOverride,
      stylePrompt: parsed.data.stylePrompt,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to analyze guitar riff",
      },
      { status: 400 },
    );
  }
}
