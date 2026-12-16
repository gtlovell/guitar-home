import { calculateAICostUsd, getDefaultModelForProvider } from "@/core";
import {
  AIProviderError,
  buildSimulatedStructuredResponse,
  estimateTokensFromText,
  parseAndValidateStructuredJson,
  type AIProvider,
  type AIProviderAdapterOptions,
  type AIStructuredRequest,
  type AIStructuredResponse,
} from "../provider";

interface XAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: {
    message?: string;
  };
}

/**
 * xAI / Grok server-side AIProvider adapter (OpenAI-compatible REST endpoint
 * with JSON object mode and strict Zod validation).
 */
export class XAIProvider implements AIProvider {
  public readonly id = "xai" as const;
  public readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly allowSimulatedFallback: boolean;
  private readonly fetchImpl: typeof fetch;

  public constructor(options: AIProviderAdapterOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.XAI_API_KEY ?? "").trim();
    this.baseUrl = (options.baseUrl ?? "https://api.x.ai/v1").replace(/\/$/, "");
    this.defaultModel = options.defaultModel ?? getDefaultModelForProvider("xai");
    this.allowSimulatedFallback = options.allowSimulatedFallback ?? true;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  public async generateStructured<T>(
    request: AIStructuredRequest<T>,
  ): Promise<AIStructuredResponse<T>> {
    const model = request.model?.trim() || this.defaultModel;
    if (!this.isConfigured()) {
      if (this.allowSimulatedFallback) {
        return buildSimulatedStructuredResponse(this.id, model, request);
      }
      throw new AIProviderError(
        this.id,
        "XAI_API_KEY is not configured in environment.",
        401,
      );
    }

    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: request.temperature ?? 0.2,
        response_format: { type: "json_object" },
        ...(request.maxOutputTokens
          ? { max_tokens: request.maxOutputTokens }
          : {}),
        messages: [
          { role: "system", content: request.systemPrompt },
          { role: "user", content: request.userPrompt },
        ],
      }),
    });

    const payload = (await response
      .json()
      .catch(() => ({}))) as XAIChatCompletionResponse;

    if (!response.ok) {
      throw new AIProviderError(
        this.id,
        payload.error?.message || `xAI API returned HTTP ${response.status}`,
        response.status,
      );
    }

    const rawText = payload.choices?.[0]?.message?.content ?? "";
    const data = parseAndValidateStructuredJson(
      rawText,
      request.schema,
      this.id,
      model,
    );

    const inputTokens =
      payload.usage?.prompt_tokens ??
      estimateTokensFromText(request.systemPrompt + request.userPrompt);
    const outputTokens =
      payload.usage?.completion_tokens ?? estimateTokensFromText(rawText);
    const costEstimateUsd = calculateAICostUsd(
      this.id,
      model,
      inputTokens,
      outputTokens,
    );

    return {
      data,
      provider: this.id,
      model,
      inputTokens,
      outputTokens,
      costEstimateUsd,
      executionMode: "live-api",
      rawText,
    };
  }
}
