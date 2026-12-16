import { NextResponse } from "next/server";
import { z } from "zod";
import {
  BackingProviderIdSchema,
  BackingStylePresetIdSchema,
  type StemSeparationModel,
} from "@/core";
import { generateAndAlignRiffBacking } from "@/server/backing";

export const dynamic = "force-dynamic";

const GenerateJsonSchema = z.object({
  riffAttemptId: z.string().min(1),
  providerId: BackingProviderIdSchema.default("local_synth"),
  stylePreset: BackingStylePresetIdSchema.default("tight_funk"),
  stylePrompt: z.string().default("tight funk pocket, crisp drums and bass"),
  stemModel: z.enum(["htdemucs_6s", "bs-roformer"]).default("htdemucs_6s"),
  loopBars: z.number().int().min(4).max(16).default(4),
  includeKeys: z.boolean().default(true),
  bpmOverride: z.number().finite().min(40).max(240).optional(),
  title: z.string().optional(),
  backingTrackId: z.string().min(1).nullable().optional(),
  seed: z.number().int().optional(),
});

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const riffAttemptId = String(formData.get("riffAttemptId") ?? "").trim();
      const providerRaw = String(formData.get("providerId") ?? "suno_upload").trim();
      const stylePresetRaw = String(formData.get("stylePreset") ?? "tight_funk").trim();
      const stylePrompt = String(formData.get("stylePrompt") ?? "").trim();
      const stemModelRaw = String(formData.get("stemModel") ?? "htdemucs_6s").trim();
      const loopBarsRaw = Number(formData.get("loopBars") ?? 4);
      const includeKeysRaw = String(formData.get("includeKeys") ?? "true");
      const titleRaw = formData.get("title");
      const backingTrackIdRaw = formData.get("backingTrackId");
      const backingFile = formData.get("backingFile");

      const parsed = GenerateJsonSchema.safeParse({
        riffAttemptId,
        providerId: providerRaw,
        stylePreset: stylePresetRaw,
        stylePrompt: stylePrompt || "uploaded Suno backing export",
        stemModel: stemModelRaw === "bs-roformer" ? "bs-roformer" : "htdemucs_6s",
        loopBars: Number.isFinite(loopBarsRaw) ? Math.max(4, Math.min(16, Math.round(loopBarsRaw))) : 4,
        includeKeys: includeKeysRaw !== "false",
        title: typeof titleRaw === "string" && titleRaw.trim() ? titleRaw.trim() : undefined,
        backingTrackId:
          typeof backingTrackIdRaw === "string" && backingTrackIdRaw.trim()
            ? backingTrackIdRaw.trim()
            : null,
      });

      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid backing generation form data", issues: parsed.error.issues },
          { status: 400 },
        );
      }

      let uploadedBackingBytes: Uint8Array | undefined;
      let uploadedFileName: string | undefined;
      if (backingFile instanceof File && backingFile.size > 0) {
        uploadedBackingBytes = new Uint8Array(await backingFile.arrayBuffer());
        uploadedFileName = backingFile.name;
      }

      const output = await generateAndAlignRiffBacking({
        ...parsed.data,
        stemModel: parsed.data.stemModel as StemSeparationModel,
        uploadedBackingBytes,
        uploadedFileName,
      });

      return NextResponse.json(output, { status: 201 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = GenerateJsonSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid backing generation request", issues: parsed.error.issues },
        { status: 400 },
      );
    }

    const output = await generateAndAlignRiffBacking({
      ...parsed.data,
      stemModel: parsed.data.stemModel as StemSeparationModel,
    });

    return NextResponse.json(output, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to generate & align riff backing track",
      },
      { status: 400 },
    );
  }
}
