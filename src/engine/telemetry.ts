/**
 * Observability — Secret-redacting Pino logger and in-memory request/token/latency metrics.
 */
import pino, { type DestinationStream, type Logger } from "pino";
import type { AppConfig } from "../config.js";

export interface TelemetrySnapshot {
  uptime_seconds: number;
  total_requests: number;
  cache_hits: number;
  cache_hit_rate: number;
  relaxation_triggered_count: number;
  fallback_count: number;
  unsupported_location_count: number;
  error_count: number;
  llm_tokens: {
    prompt: number;
    completion: number;
    total: number;
  };
  latency_avg_ms: {
    db_ms: number;
    prescore_ms: number;
    llm_ms: number;
    total_ms: number;
  };
}

export interface RecommendationTelemetryEvent {
  cacheHit: boolean;
  status: "ok" | "no_matches" | "unsupported_location";
  relaxationCount: number;
  fallbackUsed: boolean;
  dbMs: number;
  prescoreMs: number;
  llmMs: number;
  totalMs: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers['x-api-key']",
  "authorization",
  "apiKey",
  "llmApiKey",
  "LLM_API_KEY",
  "*.authorization",
  "*.apiKey",
  "*.api_key",
  "*.llmApiKey",
  "*.LLM_API_KEY",
];

/**
 * [1] Creates a Pino JSON logger with secret redaction enabled.
 */
export function createDefaultLogger(
  logLevel: AppConfig["logLevel"] = "info",
  destination?: DestinationStream,
): Logger {
  const options: pino.LoggerOptions = {
    level: logLevel,
    redact: {
      paths: REDACT_PATHS,
      censor: "[Redacted]",
    },
  };
  return destination ? pino(options, destination) : pino(options);
}

/**
 * [2] Tracks lightweight in-memory operational counters and stage latency averages.
 */
export class MetricsTracker {
  private readonly startedAt = Date.now();
  private totalRequests = 0;
  private cacheHits = 0;
  private relaxationTriggeredCount = 0;
  private fallbackCount = 0;
  private unsupportedLocationCount = 0;
  private errorCount = 0;
  private promptTokens = 0;
  private completionTokens = 0;
  private totalTokens = 0;
  private sumDbMs = 0;
  private sumPrescoreMs = 0;
  private sumLlmMs = 0;
  private sumTotalMs = 0;

  /** [2.1] Record counters, token usage, and stage timings after each recommendation request. */
  recordRecommendation(event: RecommendationTelemetryEvent): void {
    this.totalRequests += 1;
    if (event.cacheHit) this.cacheHits += 1;
    if (event.relaxationCount > 0) this.relaxationTriggeredCount += 1;
    if (event.fallbackUsed) this.fallbackCount += 1;
    if (event.status === "unsupported_location") this.unsupportedLocationCount += 1;

    this.promptTokens += event.promptTokens ?? 0;
    this.completionTokens += event.completionTokens ?? 0;
    this.totalTokens += event.totalTokens ?? 0;

    this.sumDbMs += event.dbMs;
    this.sumPrescoreMs += event.prescoreMs;
    this.sumLlmMs += event.llmMs;
    this.sumTotalMs += event.totalMs;
  }

  /** [2.2] Increment unhandled API error counter. */
  recordError(): void {
    this.errorCount += 1;
  }

  /** [2.3] Return aggregated metrics snapshot served on `GET /metrics`. */
  getSnapshot(): TelemetrySnapshot {
    const count = this.totalRequests;
    const round2 = (value: number): number => Math.round(value * 100) / 100;

    return {
      uptime_seconds: Math.round((Date.now() - this.startedAt) / 1000),
      total_requests: count,
      cache_hits: this.cacheHits,
      cache_hit_rate: count > 0 ? round2(this.cacheHits / count) : 0,
      relaxation_triggered_count: this.relaxationTriggeredCount,
      fallback_count: this.fallbackCount,
      unsupported_location_count: this.unsupportedLocationCount,
      error_count: this.errorCount,
      llm_tokens: {
        prompt: this.promptTokens,
        completion: this.completionTokens,
        total: this.totalTokens,
      },
      latency_avg_ms: {
        db_ms: count > 0 ? round2(this.sumDbMs / count) : 0,
        prescore_ms: count > 0 ? round2(this.sumPrescoreMs / count) : 0,
        llm_ms: count > 0 ? round2(this.sumLlmMs / count) : 0,
        total_ms: count > 0 ? round2(this.sumTotalMs / count) : 0,
      },
    };
  }
}
