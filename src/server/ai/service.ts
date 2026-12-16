import crypto from "node:crypto";
import {
  AIProviderSettingsSchema,
  ApprovedAIProviderSchema,
  aggregateAIUsage,
  getDefaultModelForProvider,
  getModelSpec,
  type AIProviderSettings,
  type AIUsage,
  type AIUsageSummary,
  type ApprovedAIProvider,
} from "@/core";
import { getServerAssetStore } from "@/server/storage/assets";
import type { ServerStorageContext } from "@/server/storage/sqlite-adapter";
import { GeminiProvider } from "./adapters/gemini";
import { LocalOpenAICompatibleProvider } from "./adapters/local";
import { OpenAIProvider } from "./adapters/openai";
import { XAIProvider } from "./adapters/xai";
import {
  AIProviderError,
  type AIProvider,
  type AIProviderAdapterOptions,
  type AIStructuredRequest,
  type AIStructuredResponse,
} from "./provider";

export { AIProviderError };

const AI_PROVIDER_SETTINGS_KEY = "settings/ai-provider.json";

export interface AIProviderStatusInfo {
  provider: ApprovedAIProvider;
  label: string;
  configured: boolean;
  envVarName: string | null;
  supportsAudio: boolean;
  supportsVision: boolean;
  defaultModel: string;
}

export function getEnvDefaultProvider(): ApprovedAIProvider {
  const raw = (process.env.AI_DEFAULT_PROVIDER ?? "gemini").trim().toLowerCase();
  const parsed = ApprovedAIProviderSchema.safeParse(raw);
  return parsed.success ? parsed.data : "gemini";
}

export function getDefaultAIProviderSettings(): AIProviderSettings {
  const provider = getEnvDefaultProvider();
  return AIProviderSettingsSchema.parse({
    provider,
    model: getDefaultModelForProvider(provider),
    localEndpointUrl:
      process.env.LOCAL_AI_BASE_URL?.trim() || "http://127.0.0.1:11434/v1",
    localModel: "local-dsp-hybrid",
    allowSimulatedFallback: true,
  });
}

export async function getAIProviderSettings(): Promise<AIProviderSettings> {
  const defaults = getDefaultAIProviderSettings();
  const store = getServerAssetStore();
  const asset = await store.get(AI_PROVIDER_SETTINGS_KEY);
  if (!asset) return defaults;

  try {
    const raw = JSON.parse(Buffer.from(asset.data).toString("utf8")) as unknown;
    const parsed = AIProviderSettingsSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // Fall back to defaults
  }
  return defaults;
}

export async function saveAIProviderSettings(
  input: Partial<AIProviderSettings>,
): Promise<AIProviderSettings> {
  const current = await getAIProviderSettings();

  const providerCheck =
    input.provider !== undefined
      ? ApprovedAIProviderSchema.safeParse(input.provider)
      : { success: true as const, data: current.provider };

  if (!providerCheck.success) {
    throw new AIProviderError(
      current.provider,
      `Provider "${String(input.provider)}" is not permitted. Only openai, gemini, xai, and local are allowed.`,
      400,
    );
  }

  const nextProvider = providerCheck.data;
  const providerChanged = nextProvider !== current.provider;
  const requestedModel = input.model?.trim();

  // If provider changed and caller didn't pass a model belonging to the new provider, snap to its default
  let nextModel = requestedModel || current.model;
  if (providerChanged && !requestedModel) {
    nextModel =
      nextProvider === "local"
        ? input.localModel?.trim() || current.localModel || "local-dsp-hybrid"
        : getDefaultModelForProvider(nextProvider);
  } else if (nextProvider !== "local") {
    const spec = getModelSpec(nextProvider, nextModel);
    nextModel = spec.id;
  }

  const nextLocalUrl = (
    input.localEndpointUrl ?? current.localEndpointUrl
  )
    .trim()
    .replace(/\/$/, "");
  if (nextLocalUrl && !/^https?:\/\/.+/.test(nextLocalUrl)) {
    throw new AIProviderError(
      nextProvider,
      "Local AI endpoint URL must start with http:// or https://",
      400,
    );
  }

  const normalized = AIProviderSettingsSchema.parse({
    provider: nextProvider,
    model: nextModel,
    localEndpointUrl: nextLocalUrl || "http://127.0.0.1:11434/v1",
    localModel:
      input.localModel?.trim() ||
      (nextProvider === "local" ? nextModel : current.localModel) ||
      "local-dsp-hybrid",
    allowSimulatedFallback:
      input.allowSimulatedFallback ?? current.allowSimulatedFallback,
  });

  const store = getServerAssetStore();
  await store.put(
    AI_PROVIDER_SETTINGS_KEY,
    new Uint8Array(Buffer.from(JSON.stringify(normalized, null, 2), "utf8")),
    { contentType: "application/json" },
  );
  return normalized;
}

export function getAIProviderStatuses(): AIProviderStatusInfo[] {
  return [
    {
      provider: "gemini",
      label: "Google Gemini",
      configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      envVarName: "GEMINI_API_KEY",
      supportsAudio: true,
      supportsVision: true,
      defaultModel: getDefaultModelForProvider("gemini"),
    },
    {
      provider: "openai",
      label: "OpenAI",
      configured: Boolean(process.env.OPENAI_API_KEY?.trim()),
      envVarName: "OPENAI_API_KEY",
      supportsAudio: true,
      supportsVision: true,
      defaultModel: getDefaultModelForProvider("openai"),
    },
    {
      provider: "xai",
      label: "xAI / Grok",
      configured: Boolean(process.env.XAI_API_KEY?.trim()),
      envVarName: "XAI_API_KEY",
      supportsAudio: false,
      supportsVision: false,
      defaultModel: getDefaultModelForProvider("xai"),
    },
    {
      provider: "local",
      label: "Local / OpenAI-Compatible",
      configured: true,
      envVarName: null,
      supportsAudio: true,
      supportsVision: true,
      defaultModel: getDefaultModelForProvider("local"),
    },
  ];
}

/**
 * Factory creating the concrete `AIProvider` adapter for any approved provider.
 */
export function createAIProvider(
  provider: ApprovedAIProvider,
  options: AIProviderAdapterOptions = {},
): AIProvider {
  const validProvider = ApprovedAIProviderSchema.parse(provider);
  switch (validProvider) {
    case "openai":
      return new OpenAIProvider(options);
    case "gemini":
      return new GeminiProvider(options);
    case "xai":
      return new XAIProvider(options);
    case "local":
      return new LocalOpenAICompatibleProvider(options);
  }
}

export interface ExecuteStructuredAIOptions<T> extends AIStructuredRequest<T> {
  providerOverride?: ApprovedAIProvider;
  modelOverride?: string;
  /** Optional explicit AIProvider instance (useful for deterministic unit tests) */
  providerInstance?: AIProvider;
  /** Optional explicit settings override (bypasses reading settings from disk) */
  settingsOverride?: AIProviderSettings;
}

export interface ExecuteStructuredAIResult<T> extends AIStructuredResponse<T> {
  usageRecord: AIUsage;
}

/**
 * Executes a structured AI call via the configured (or overridden) `AIProvider`,
 * enforces Zod validation, and persists token counts + USD cost into SQLite `ai_usage`.
 */
export async function executeStructuredAI<T>(
  ctx: ServerStorageContext,
  options: ExecuteStructuredAIOptions<T>,
): Promise<ExecuteStructuredAIResult<T>> {
  const settings = options.settingsOverride ?? (await getAIProviderSettings());
  const providerId = options.providerOverride ?? settings.provider;

  const model =
    options.modelOverride?.trim() ||
    options.model?.trim() ||
    (providerId === settings.provider
      ? settings.model
      : providerId === "local"
        ? settings.localModel
        : getDefaultModelForProvider(providerId));

  const provider =
    options.providerInstance ??
    createAIProvider(providerId, {
      defaultModel: model,
      baseUrl: providerId === "local" ? settings.localEndpointUrl : undefined,
      allowSimulatedFallback: settings.allowSimulatedFallback,
    });

  const response = await provider.generateStructured<T>({
    ...options,
    model,
  });

  const usageRecord = ctx.repository.aiUsage.create({
    id: `aiu-${crypto.randomUUID().slice(0, 10)}`,
    provider: response.provider,
    model: response.model,
    feature: options.feature,
    input_tokens: Math.max(0, Math.round(response.inputTokens)),
    output_tokens: Math.max(0, Math.round(response.outputTokens)),
    cost_estimate: Number(Math.max(0, response.costEstimateUsd).toFixed(6)),
    created_at: new Date().toISOString(),
  });

  return {
    ...response,
    usageRecord,
  };
}

/**
 * Queries SQLite `ai_usage` and returns cumulative, per-provider, and per-lesson summaries.
 */
export function getAIUsageSummaryFromStorage(
  ctx: ServerStorageContext,
  lessonId?: string | null,
): {
  summary: AIUsageSummary;
  lessonUsage: AIUsageSummary["byLesson"][string] | null;
} {
  const rows = ctx.repository.aiUsage.list();
  const summary = aggregateAIUsage(rows);
  const cleanLessonId = lessonId?.trim();
  const lessonUsage = cleanLessonId
    ? (summary.byLesson[cleanLessonId] ?? null)
    : null;
  return { summary, lessonUsage };
}
