import { getDefaultModelForProvider } from "@/core";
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

interface LocalOpenAICompatibleResponse {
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
 * Local / OpenAI-compatible AIProvider adapter (Ollama, LM Studio, vLLM, etc.).
 * When model is `"local-dsp-hybrid"` or no local HTTP endpoint is reachable and
 * fallback is enabled, runs the DSP-anchored local structured synthesizer at $0.00 cost.
 */
export class LocalOpenAICompatibleProvider implements AIProvider {
  public readonly id = "local" as const;
  public readonly defaultModel: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly allowSimulatedFallback: boolean;
  private readonly fetchImpl: typeof fetch;

  public constructor(options: AIProviderAdapterOptions = {}) {
    this.baseUrl = (
      options.baseUrl ??
      process.env.LOCAL_AI_BASE_URL ??
      "http://127.0.0.1:11434/v1"
    )
      .trim()
      .replace(/\/$/, "");
    this.apiKey = (options.apiKey ?? process.env.LOCAL_AI_API_KEY ?? "").trim();
    this.defaultModel = options.defaultModel ?? getDefaultModelForProvider("local");
    this.allowSimulatedFallback = options.allowSimulatedFallback ?? true;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public isConfigured(): boolean {
    return true;
  }

  public async generateStructured<T>(
    request: AIStructuredRequest<T>,
  ): Promise<AIStructuredResponse<T>> {
    const model = request.model?.trim() || this.defaultModel;

    // Built-in local DSP-anchored hybrid mode runs deterministically offline at $0 cost
    if (model === "local-dsp-hybrid" || !/^https?:\/\/.+/.test(this.baseUrl)) {
      return buildSimulatedStructuredResponse(this.id, model, request);
    }

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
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
        .catch(() => ({}))) as LocalOpenAICompatibleResponse;

      if (!response.ok) {
        throw new AIProviderError(
          this.id,
          payload.error?.message ||
            `Local AI endpoint returned HTTP ${response.status}`,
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

      return {
        data,
        provider: this.id,
        model,
        inputTokens,
        outputTokens,
        costEstimateUsd: 0,
        executionMode: "live-api",
        rawText,
      };
    } catch (err) {
      // Never swallow Zod validation errors from a real local endpoint response
      if (err instanceof Error && err.name === "AIValidationError") {
        throw err;
      }
      if (this.allowSimulatedFallback && request.simulationFallback) {
        return buildSimulatedStructuredResponse(this.id, model, request);
      }
      throw err instanceof AIProviderError
        ? err
        : new AIProviderError(
            this.id,
            err instanceof Error
              ? err.message
              : "Failed to reach local OpenAI-compatible AI endpoint",
          );
    }
  }
}
