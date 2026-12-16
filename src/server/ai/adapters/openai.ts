import { calculateAICostUsd, getDefaultModelForProvider, getModelSpec } from "@/core";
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

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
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
 * OpenAI server-side AIProvider adapter (supports audio input via `gpt-4o-audio-preview`
 * / `gpt-4o-mini-audio-preview`, vision frames, and strict Zod-validated JSON output).
 */
export class OpenAIProvider implements AIProvider {
  public readonly id = "openai" as const;
  public readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly allowSimulatedFallback: boolean;
  private readonly fetchImpl: typeof fetch;

  public constructor(options: AIProviderAdapterOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.OPENAI_API_KEY ?? "").trim();
    this.baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    this.defaultModel = options.defaultModel ?? getDefaultModelForProvider("openai");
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
        "OPENAI_API_KEY is not configured in environment.",
        401,
      );
    }

    const spec = getModelSpec(this.id, model);
    const userParts: Array<Record<string, unknown>> = [
      { type: "text", text: request.userPrompt },
    ];

    if (request.audio && spec.supportsAudio) {
      userParts.push({
        type: "input_audio",
        input_audio: {
          data: request.audio.dataBase64,
          format: request.audio.mimeType === "audio/mp3" ? "mp3" : "wav",
        },
      });
    }

    if (request.videoFrames && request.videoFrames.length > 0 && spec.supportsVision) {
      for (const frame of request.videoFrames) {
        userParts.push({
          type: "image_url",
          image_url: {
            url: `data:${frame.mimeType};base64,${frame.dataBase64}`,
          },
        });
      }
    }

    const body: Record<string, unknown> = {
      model,
      temperature: request.temperature ?? 0.2,
      messages: [
        { role: "system", content: request.systemPrompt },
        {
          role: "user",
          content: userParts.length === 1 ? request.userPrompt : userParts,
        },
      ],
    };

    if (request.maxOutputTokens) {
      body.max_tokens = request.maxOutputTokens;
    }

    // Audio preview models use prompt-enforced JSON; text/vision chat models also support response_format
    if (!model.includes("audio-preview")) {
      body.response_format = { type: "json_object" };
    }

    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    const payload = (await response
      .json()
      .catch(() => ({}))) as OpenAIChatCompletionResponse;

    if (!response.ok) {
      throw new AIProviderError(
        this.id,
        payload.error?.message || `OpenAI API returned HTTP ${response.status}`,
        response.status,
      );
    }

    const rawContent = payload.choices?.[0]?.message?.content;
    const rawText =
      typeof rawContent === "string"
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent.map((part) => part.text ?? "").join("\n")
          : "";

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
