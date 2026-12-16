import { NextResponse } from "next/server";
import { AI_MODEL_CATALOG, type ApprovedAIProvider } from "@/core";
import {
  AIProviderError,
  getAIProviderSettings,
  getAIProviderStatuses,
  saveAIProviderSettings,
} from "@/server/ai/service";

export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await getAIProviderSettings();
  const providers = getAIProviderStatuses();
  return NextResponse.json({
    settings,
    providers,
    models: AI_MODEL_CATALOG,
    policy: {
      allowedProviders: ["openai", "gemini", "xai", "local"],
    },
  });
}

export async function PUT(request: Request) {
  try {
    const body = (await request.json()) as {
      provider?: ApprovedAIProvider;
      model?: string;
      localEndpointUrl?: string;
      localModel?: string;
      allowSimulatedFallback?: boolean;
    };

    const saved = await saveAIProviderSettings(body);
    const providers = getAIProviderStatuses();
    return NextResponse.json({
      settings: saved,
      providers,
      models: AI_MODEL_CATALOG,
    });
  } catch (err) {
    const status = err instanceof AIProviderError ? (err.statusCode ?? 400) : 400;
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to save AI provider settings",
      },
      { status },
    );
  }
}
