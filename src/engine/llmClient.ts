/**
 * Pipeline Step 5 (Groq Call) — Send prompts to Groq API in JSON mode with timeout & 1 retry.
 */
import Groq from "groq-sdk";
import type { AppConfig } from "../config.js";

export interface LLMGenerateRequest {
  systemPrompt: string;
  userPrompt: string;
  timeoutMs?: number;
}

export interface LLMTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface LLMGenerateResult {
  rawText: string;
  model: string;
  provider: string;
  tokenUsage?: LLMTokenUsage;
  latencyMs: number;
}

export interface LLMClient {
  generateRecommendations(input: LLMGenerateRequest): Promise<LLMGenerateResult>;
}

/** [1] Check if an error is transient (429 rate limit, 5xx, or network timeout) and safe to retry. */
function isRetryableStatus(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const status = (error as { status?: unknown }).status;
  if (typeof status === "number") {
    return status === 429 || status >= 500;
  }
  const code = (error as { code?: unknown }).code;
  return code === "ECONNRESET" || code === "ETIMEDOUT" || code === "APIConnectionError";
}

/** [2] Simple async delay used before retrying a transient Groq failure. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * [3] Groq API adapter using groq-sdk with JSON object mode, timeout enforcement, and single retry.
 */
export class GroqLLMClient implements LLMClient {
  private readonly client: Groq;
  private readonly model: string;
  private readonly defaultTimeoutMs: number;

  constructor(options: {
    apiKey: string;
    model: string;
    timeoutMs: number;
    baseUrl?: string;
    groqClient?: Groq;
  }) {
    this.model = options.model;
    this.defaultTimeoutMs = options.timeoutMs;
    this.client =
      options.groqClient ??
      new Groq({
        apiKey: options.apiKey,
        baseURL: options.baseUrl,
        timeout: options.timeoutMs,
        maxRetries: 0,
      });
  }

  /** [3.1] Call `chat.completions.create()` (1 call normally, max 2 on transient error retry). */
  async generateRecommendations(input: LLMGenerateRequest): Promise<LLMGenerateResult> {
    const startedAt = Date.now();
    const timeoutMs = input.timeoutMs ?? this.defaultTimeoutMs;
    const maxAttempts = 2;

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const completion = await this.client.chat.completions.create(
          {
            model: this.model,
            temperature: 0.2,
            ...(this.model.startsWith("openai/gpt-oss")
              ? { reasoning_effort: "low" as const }
              : {}),
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: input.systemPrompt },
              { role: "user", content: input.userPrompt },
            ],
          },
          { timeout: timeoutMs },
        );

        const rawText = completion.choices[0]?.message?.content ?? "";
        if (!rawText.trim()) {
          throw new Error("Groq returned an empty completion payload.");
        }

        const usage = completion.usage;
        return {
          rawText,
          model: completion.model || this.model,
          provider: "groq",
          tokenUsage: usage
            ? {
                promptTokens: usage.prompt_tokens,
                completionTokens: usage.completion_tokens,
                totalTokens: usage.total_tokens,
              }
            : undefined,
          latencyMs: Date.now() - startedAt,
        };
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts && isRetryableStatus(error)) {
          await sleep(250);
          continue;
        }
        throw error;
      }
    }

    throw lastError;
  }
}

/**
 * [4] Creates the configured LLM client or returns null when no valid API key is present.
 */
export function createLLMClient(config: AppConfig): LLMClient | null {
  if (!config.llmConfigured || config.llmProvider === "mock" || !config.llmApiKey) {
    return null;
  }

  if (config.llmProvider === "groq") {
    return new GroqLLMClient({
      apiKey: config.llmApiKey,
      model: config.llmModel,
      baseUrl: config.groqBaseUrl,
      timeoutMs: config.llmTimeoutMs,
    });
  }

  throw new Error(
    `Unsupported LLM_PROVIDER "${config.llmProvider}". Configure "groq" or provide a custom LLMClient.`,
  );
}
