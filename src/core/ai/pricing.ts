import type { AIUsage, ApprovedAIProvider } from "../schema/entities";
import {
  parseAIFeatureKey,
  type AIJobCostEstimate,
  type AILessonUsageBreakdown,
  type AIModelSpec,
  type AIProviderUsageBreakdown,
  type AIUsageSummary,
} from "./types";

/**
 * Curated pricing & capability catalog for approved AI providers only:
 * OpenAI, Google Gemini, xAI/Grok, and local OpenAI-compatible endpoints.
 */
export const AI_MODEL_CATALOG: readonly AIModelSpec[] = [
  // Google Gemini (multimodal audio + vision)
  {
    provider: "gemini",
    id: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash (Audio + Vision · Fast)",
    supportsAudio: true,
    supportsVision: true,
    inputPricePer1M: 0.3,
    outputPricePer1M: 2.5,
    audioInputTokensPerSec: 32,
    contextWindow: 1_000_000,
  },
  {
    provider: "gemini",
    id: "gemini-2.5-pro",
    label: "Gemini 2.5 Pro (Audio + Vision · High Accuracy)",
    supportsAudio: true,
    supportsVision: true,
    inputPricePer1M: 1.25,
    outputPricePer1M: 10.0,
    audioInputTokensPerSec: 32,
    contextWindow: 1_000_000,
  },
  // OpenAI (multimodal audio + structured JSON)
  {
    provider: "openai",
    id: "gpt-4o-audio-preview",
    label: "GPT-4o Audio Preview (Audio Input)",
    supportsAudio: true,
    supportsVision: false,
    inputPricePer1M: 2.5,
    outputPricePer1M: 10.0,
    audioInputTokensPerSec: 40,
    contextWindow: 128_000,
  },
  {
    provider: "openai",
    id: "gpt-4o-mini-audio-preview",
    label: "GPT-4o Mini Audio Preview (Audio Input · Low Cost)",
    supportsAudio: true,
    supportsVision: false,
    inputPricePer1M: 0.15,
    outputPricePer1M: 0.6,
    audioInputTokensPerSec: 40,
    contextWindow: 128_000,
  },
  {
    provider: "openai",
    id: "gpt-4o",
    label: "GPT-4o (Vision + Structured JSON)",
    supportsAudio: false,
    supportsVision: true,
    inputPricePer1M: 2.5,
    outputPricePer1M: 10.0,
    audioInputTokensPerSec: 0,
    contextWindow: 128_000,
  },
  // xAI / Grok
  {
    provider: "xai",
    id: "grok-3-mini",
    label: "Grok 3 Mini (Fast Structured JSON)",
    supportsAudio: false,
    supportsVision: false,
    inputPricePer1M: 0.3,
    outputPricePer1M: 0.5,
    audioInputTokensPerSec: 0,
    contextWindow: 131_072,
  },
  {
    provider: "xai",
    id: "grok-3",
    label: "Grok 3 (Deep Tab & Theory Reasoning)",
    supportsAudio: false,
    supportsVision: false,
    inputPricePer1M: 3.0,
    outputPricePer1M: 15.0,
    audioInputTokensPerSec: 0,
    contextWindow: 131_072,
  },
  // Local / OpenAI-compatible (Ollama, vLLM, LM Studio, or built-in DSP hybrid)
  {
    provider: "local",
    id: "local-dsp-hybrid",
    label: "Local DSP-Anchored Hybrid ($0.00 / Offline)",
    supportsAudio: true,
    supportsVision: true,
    inputPricePer1M: 0,
    outputPricePer1M: 0,
    audioInputTokensPerSec: 32,
    contextWindow: 64_000,
  },
] as const;

export const MAX_AI_CHUNK_SECONDS = 20;

export function getModelsForProvider(
  provider: ApprovedAIProvider,
): AIModelSpec[] {
  return AI_MODEL_CATALOG.filter((m) => m.provider === provider);
}

export function getDefaultModelForProvider(
  provider: ApprovedAIProvider,
): string {
  const models = getModelsForProvider(provider);
  return models[0]?.id ?? "local-dsp-hybrid";
}

export function getModelSpec(
  provider: ApprovedAIProvider,
  model?: string | null,
): AIModelSpec {
  const trimmed = model?.trim();
  if (trimmed) {
    const exact = AI_MODEL_CATALOG.find(
      (m) => m.provider === provider && m.id === trimmed,
    );
    if (exact) return exact;
    if (provider === "local") {
      return {
        provider: "local",
        id: trimmed,
        label: `Local (${trimmed})`,
        supportsAudio: true,
        supportsVision: false,
        inputPricePer1M: 0,
        outputPricePer1M: 0,
        audioInputTokensPerSec: 32,
        contextWindow: 64_000,
      };
    }
  }
  const fallback = getModelsForProvider(provider)[0];
  return (
    fallback ?? {
      provider,
      id: trimmed || getDefaultModelForProvider(provider),
      label: trimmed || provider,
      supportsAudio: false,
      supportsVision: false,
      inputPricePer1M: 0,
      outputPricePer1M: 0,
      audioInputTokensPerSec: 0,
      contextWindow: 32_000,
    }
  );
}

/**
 * Computes transparent USD cost estimate from token counts and model pricing.
 */
export function calculateAICostUsd(
  provider: ApprovedAIProvider,
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const spec = getModelSpec(provider, model);
  const safeIn = Math.max(0, Math.round(inputTokens));
  const safeOut = Math.max(0, Math.round(outputTokens));
  const raw =
    (safeIn / 1_000_000) * spec.inputPricePer1M +
    (safeOut / 1_000_000) * spec.outputPricePer1M;
  return Number(raw.toFixed(6));
}

/**
 * Pre-flight cost estimate before running a multimodal AI Song-to-Lesson job.
 */
export function estimateMultimodalJobCost(params: {
  provider: ApprovedAIProvider;
  model?: string | null;
  durationSeconds: number;
  maxChunkSeconds?: number;
  videoFrameCount?: number;
}): AIJobCostEstimate {
  const spec = getModelSpec(params.provider, params.model);
  const safeDuration = Math.max(0.5, params.durationSeconds);
  const maxChunk = Math.max(
    4,
    Math.min(MAX_AI_CHUNK_SECONDS, params.maxChunkSeconds ?? MAX_AI_CHUNK_SECONDS),
  );
  const chunkCount = Math.max(1, Math.ceil(safeDuration / maxChunk));
  const frames = Math.max(0, Math.round(params.videoFrameCount ?? 0));

  // Prompt tokens per chunk (~650 for DSP anchor list + schema instructions)
  const promptTokens = chunkCount * 650;
  // Audio tokens when audio-capable, else compact DSP event JSON tokens (~12 tok/sec)
  const audioTokens = spec.supportsAudio
    ? Math.round(safeDuration * spec.audioInputTokensPerSec)
    : Math.round(safeDuration * 18);
  const visionTokens = spec.supportsVision ? frames * 258 : 0;

  const estimatedInputTokens = promptTokens + audioTokens + visionTokens;
  // Structured JSON notes output (~42 tokens per second of guitar performance)
  const estimatedOutputTokens = Math.max(
    220,
    Math.round(safeDuration * 42) + chunkCount * 120,
  );
  const estimatedCostUsd = calculateAICostUsd(
    spec.provider,
    spec.id,
    estimatedInputTokens,
    estimatedOutputTokens,
  );

  return {
    provider: spec.provider,
    model: spec.id,
    chunkCount,
    durationSeconds: Number(safeDuration.toFixed(2)),
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedCostUsd,
    audioCapable: spec.supportsAudio,
  };
}

/**
 * Pre-flight cost estimate before running an AI "Propose Fix" passage job.
 */
export function estimateProposeFixCost(params: {
  provider: ApprovedAIProvider;
  model?: string | null;
  durationSeconds: number;
  noteCount: number;
  hintLength?: number;
}): AIJobCostEstimate {
  const spec = getModelSpec(params.provider, params.model);
  const safeDuration = Math.max(0.5, Math.min(MAX_AI_CHUNK_SECONDS, params.durationSeconds));
  const noteCount = Math.max(1, params.noteCount);
  const hintTokens = Math.ceil((params.hintLength ?? 0) / 4);

  const promptTokens = 520 + noteCount * 38 + hintTokens;
  const audioTokens = spec.supportsAudio
    ? Math.round(safeDuration * spec.audioInputTokensPerSec)
    : Math.round(safeDuration * 14);
  const estimatedInputTokens = promptTokens + audioTokens;
  const estimatedOutputTokens = Math.max(180, noteCount * 46 + 110);
  const estimatedCostUsd = calculateAICostUsd(
    spec.provider,
    spec.id,
    estimatedInputTokens,
    estimatedOutputTokens,
  );

  return {
    provider: spec.provider,
    model: spec.id,
    chunkCount: 1,
    durationSeconds: Number(safeDuration.toFixed(2)),
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedCostUsd,
    audioCapable: spec.supportsAudio,
  };
}

/**
 * Pre-flight cost estimate before running a post-session Measured AI Practice Coach review.
 */
export function estimateCoachCost(params: {
  provider: ApprovedAIProvider;
  model?: string | null;
  metricCount?: number;
  attemptCount?: number;
}): AIJobCostEstimate {
  const spec = getModelSpec(params.provider, params.model);
  const metricCount = Math.max(4, Math.round(params.metricCount ?? 18));
  const attemptCount = Math.max(1, Math.round(params.attemptCount ?? 4));

  // System prompt + verified telemetry catalog + structured output schema instructions
  const estimatedInputTokens = 580 + metricCount * 28 + attemptCount * 24;
  const estimatedOutputTokens = 420;
  const estimatedCostUsd = calculateAICostUsd(
    spec.provider,
    spec.id,
    estimatedInputTokens,
    estimatedOutputTokens,
  );

  return {
    provider: spec.provider,
    model: spec.id,
    chunkCount: 1,
    durationSeconds: 0,
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedCostUsd,
    audioCapable: spec.supportsAudio,
  };
}

/**
 * Pre-flight cost estimate before running optional multimodal AI refinement
 * on a tracked practice video's fretboard/hand/chord overlays (M14 / LOV-294).
 */
export function estimateVideoOverlayRefinementCost(params: {
  provider: ApprovedAIProvider;
  model?: string | null;
  frameCount?: number;
  keyframeCount?: number;
  durationSeconds?: number;
}): AIJobCostEstimate {
  const spec = getModelSpec(params.provider, params.model);
  const frameCount = Math.max(1, Math.round(params.frameCount ?? 24));
  const keyframeCount = Math.max(0, Math.min(8, Math.round(params.keyframeCount ?? 4)));
  const durationSeconds = Math.max(0, params.durationSeconds ?? 8);

  const promptTokens = 480 + Math.min(60, frameCount) * 18;
  const visionTokens = spec.supportsVision ? keyframeCount * 258 : 0;
  const estimatedInputTokens = promptTokens + visionTokens;
  const estimatedOutputTokens = 320 + Math.min(40, frameCount) * 12;
  const estimatedCostUsd = calculateAICostUsd(
    spec.provider,
    spec.id,
    estimatedInputTokens,
    estimatedOutputTokens,
  );

  return {
    provider: spec.provider,
    model: spec.id,
    chunkCount: 1,
    durationSeconds: Number(durationSeconds.toFixed(2)),
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedCostUsd,
    audioCapable: spec.supportsAudio,
  };
}

/**
 * Formats USD cost cleanly for Settings and Lesson headers (shows 4 decimals for small sub-cent jobs).
 */
export function formatUsdCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.0000";
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  if (usd >= 0.01) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(4)}`;
}

/**
 * Aggregates raw SQLite `AIUsage` rows into cumulative, per-provider, and per-lesson totals.
 */
export function aggregateAIUsage(rows: readonly AIUsage[]): AIUsageSummary {
  const emptyBucket = (): AIProviderUsageBreakdown => ({
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  });

  const byProvider: Record<ApprovedAIProvider, AIProviderUsageBreakdown> = {
    openai: emptyBucket(),
    gemini: emptyBucket(),
    xai: emptyBucket(),
    local: emptyBucket(),
  };

  const byLesson: Record<string, AILessonUsageBreakdown> = {};

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;

  for (const row of rows) {
    totalInputTokens += row.input_tokens;
    totalOutputTokens += row.output_tokens;
    totalCostUsd += row.cost_estimate;

    const bucket = byProvider[row.provider];
    bucket.calls += 1;
    bucket.inputTokens += row.input_tokens;
    bucket.outputTokens += row.output_tokens;
    bucket.costUsd = Number((bucket.costUsd + row.cost_estimate).toFixed(6));

    const parsed = parseAIFeatureKey(row.feature);
    if (
      parsed.targetId &&
      (parsed.kind === "multimodal_lesson" || parsed.kind === "propose_fix")
    ) {
      const existing = byLesson[parsed.targetId];
      if (!existing) {
        byLesson[parsed.targetId] = {
          lessonId: parsed.targetId,
          calls: 1,
          inputTokens: row.input_tokens,
          outputTokens: row.output_tokens,
          costUsd: Number(row.cost_estimate.toFixed(6)),
          lastModel: row.model,
          lastProvider: row.provider,
          lastUpdatedAt: row.created_at,
        };
      } else {
        existing.calls += 1;
        existing.inputTokens += row.input_tokens;
        existing.outputTokens += row.output_tokens;
        existing.costUsd = Number(
          (existing.costUsd + row.cost_estimate).toFixed(6),
        );
        if (row.created_at > existing.lastUpdatedAt) {
          existing.lastModel = row.model;
          existing.lastProvider = row.provider;
          existing.lastUpdatedAt = row.created_at;
        }
      }
    }
  }

  return {
    totalCalls: rows.length,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    byProvider,
    byLesson,
    recent: [...rows].slice(0, 50),
  };
}
