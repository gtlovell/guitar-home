import type { z } from "zod";
import {
  calculateAICostUsd,
  getModelSpec,
  type ApprovedAIProvider,
} from "@/core";

export interface AIAudioAttachment {
  /** Base64-encoded audio payload (PCM16 WAV preferred) */
  dataBase64: string;
  mimeType: "audio/wav" | "audio/mp3";
  durationSeconds: number;
}

export interface AIVideoFrameAttachment {
  timeSec: number;
  dataBase64: string;
  mimeType: "image/jpeg" | "image/png";
}

export interface AIStructuredRequest<T> {
  feature: string;
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  audio?: AIAudioAttachment;
  videoFrames?: readonly AIVideoFrameAttachment[];
  temperature?: number;
  maxOutputTokens?: number;
  /**
   * Optional deterministic DSP-anchored structured synthesizer used when
   * `allowSimulatedFallback` is enabled and no live API key / local endpoint is available.
   */
  simulationFallback?: () => T;
}

export interface AIStructuredResponse<T> {
  data: T;
  provider: ApprovedAIProvider;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costEstimateUsd: number;
  executionMode: "live-api" | "dsp-simulated";
  rawText: string;
}

export interface AIProviderAdapterOptions {
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  allowSimulatedFallback?: boolean;
  fetchImpl?: typeof fetch;
}

export interface AIProvider {
  readonly id: ApprovedAIProvider;
  readonly defaultModel: string;
  isConfigured(): boolean;
  generateStructured<T>(
    request: AIStructuredRequest<T>,
  ): Promise<AIStructuredResponse<T>>;
}

export class AIProviderError extends Error {
  public readonly provider: ApprovedAIProvider;
  public readonly statusCode?: number;

  public constructor(
    provider: ApprovedAIProvider,
    message: string,
    statusCode?: number,
  ) {
    super(message);
    this.name = "AIProviderError";
    this.provider = provider;
    this.statusCode = statusCode;
  }
}

export class AIValidationError extends AIProviderError {
  public readonly issues: unknown;

  public constructor(
    provider: ApprovedAIProvider,
    model: string,
    message: string,
    issues?: unknown,
  ) {
    super(provider, `[${provider}:${model}] Structured JSON validation failed: ${message}`);
    this.name = "AIValidationError";
    this.issues = issues;
  }
}

/**
 * Strips optional markdown JSON fences and extracts the outermost JSON object/array.
 */
export function extractJsonFromText(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/**
 * Parses model text output as JSON and enforces strict Zod schema validation.
 */
export function parseAndValidateStructuredJson<T>(
  rawText: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  provider: ApprovedAIProvider,
  model: string,
): T {
  const jsonSlice = extractJsonFromText(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonSlice);
  } catch (err) {
    throw new AIValidationError(
      provider,
      model,
      err instanceof Error ? err.message : "Response was not valid JSON",
    );
  }

  const result = schema.safeParse(parsedJson);
  if (!result.success) {
    const summary = result.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    throw new AIValidationError(provider, model, summary, result.error.issues);
  }
  return result.data;
}

export function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Runs a deterministic DSP-anchored fallback through the EXACT same Zod validation
 * and token/cost accounting pipeline when a cloud API key is not configured and
 * offline fallback is enabled.
 */
export function buildSimulatedStructuredResponse<T>(
  provider: ApprovedAIProvider,
  model: string,
  request: AIStructuredRequest<T>,
): AIStructuredResponse<T> {
  if (!request.simulationFallback) {
    throw new AIProviderError(
      provider,
      `Provider "${provider}" is not configured (missing API key) and no local DSP fallback is available for this request.`,
      503,
    );
  }

  const spec = getModelSpec(provider, model);
  const rawPayload = request.simulationFallback();
  const rawText = JSON.stringify(rawPayload);
  const data = parseAndValidateStructuredJson(
    rawText,
    request.schema,
    provider,
    model,
  );

  const audioTokens = request.audio
    ? Math.round(
        request.audio.durationSeconds *
          (spec.supportsAudio ? spec.audioInputTokensPerSec : 16),
      )
    : 0;
  const visionTokens =
    spec.supportsVision && request.videoFrames
      ? request.videoFrames.length * 258
      : 0;
  const inputTokens =
    estimateTokensFromText(request.systemPrompt) +
    estimateTokensFromText(request.userPrompt) +
    audioTokens +
    visionTokens;
  const outputTokens = estimateTokensFromText(rawText);
  const costEstimateUsd = calculateAICostUsd(
    provider,
    model,
    inputTokens,
    outputTokens,
  );

  return {
    data,
    provider,
    model,
    inputTokens,
    outputTokens,
    costEstimateUsd,
    executionMode: "dsp-simulated",
    rawText,
  };
}
