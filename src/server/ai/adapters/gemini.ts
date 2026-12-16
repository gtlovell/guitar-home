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

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
  error?: {
    message?: string;
    code?: number;
  };
}

/**
 * Google Gemini server-side AIProvider adapter (native multimodal inline audio +
 * video frames + JSON output mode with strict Zod validation).
 */
export class GeminiProvider implements AIProvider {
  public readonly id = "gemini" as const;
  public readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly allowSimulatedFallback: boolean;
  private readonly fetchImpl: typeof fetch;

  public constructor(options: AIProviderAdapterOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? "").trim();
    this.baseUrl = (
      options.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta"
    ).replace(/\/$/, "");
    this.defaultModel = options.defaultModel ?? getDefaultModelForProvider("gemini");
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
        "GEMINI_API_KEY is not configured in environment.",
        401,
      );
    }

    const parts: Array<Record<string, unknown>> = [{ text: request.userPrompt }];

    if (request.audio) {
      parts.push({
        inlineData: {
          mimeType: request.audio.mimeType,
          data: request.audio.dataBase64,
        },
      });
    }

    if (request.videoFrames && request.videoFrames.length > 0) {
      for (const frame of request.videoFrames) {
        parts.push({
          text: `Sampled fretboard frame at t=${frame.timeSec.toFixed(2)}s:`,
        });
        parts.push({
          inlineData: {
            mimeType: frame.mimeType,
            data: frame.dataBase64,
          },
        });
      }
    }

    const endpoint = `${this.baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const response = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: request.systemPrompt }],
        },
        contents: [
          {
            role: "user",
            parts,
          },
        ],
        generationConfig: {
          temperature: request.temperature ?? 0.2,
          responseMimeType: "application/json",
          ...(request.maxOutputTokens
            ? { maxOutputTokens: request.maxOutputTokens }
            : {}),
        },
      }),
    });

    const payload = (await response
      .json()
      .catch(() => ({}))) as GeminiGenerateContentResponse;

    if (!response.ok) {
      throw new AIProviderError(
        this.id,
        payload.error?.message || `Gemini API returned HTTP ${response.status}`,
        response.status,
      );
    }

    const rawText = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("\n")
      .trim();

    const data = parseAndValidateStructuredJson(
      rawText,
      request.schema,
      this.id,
      model,
    );

    const inputTokens =
      payload.usageMetadata?.promptTokenCount ??
      estimateTokensFromText(request.systemPrompt + request.userPrompt);
    const outputTokens =
      payload.usageMetadata?.candidatesTokenCount ??
      estimateTokensFromText(rawText);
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
