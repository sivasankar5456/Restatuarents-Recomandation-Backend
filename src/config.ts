/**
 * Core Config — Load & validate `.env` settings, budget thresholds, and pipeline constants.
 */
import dotenv from "dotenv";
import path from "node:path";
import { z } from "zod";

const BACKEND_ROOT = path.resolve(import.meta.dirname, "..");

// Load only backend/.env so server secrets remain strictly isolated from frontend.
dotenv.config({ path: path.resolve(BACKEND_ROOT, ".env"), quiet: true });

/** [1] Resolve relative DB/cache paths from the backend root directory. */
export function resolveBackendPath(targetPath: string): string {
  if (path.isAbsolute(targetPath)) return targetPath;
  return path.resolve(BACKEND_ROOT, targetPath);
}

export const BUDGET_THRESHOLDS = {
  lowMax: 500,
  mediumMin: 501,
  mediumMax: 1200,
  highMin: 1201,
} as const;

export const PIPELINE_CONSTANTS = {
  MIN_CANDIDATES: 5,
  TOP_M_FOR_LLM: 12,
  DEFAULT_TOP_K: 5,
  MAX_TOP_K: 20,
  MAX_PREFERENCES_LENGTH: 500,
  MAX_REVIEW_HIGHLIGHTS_CHARS: 350,
  BAYESIAN_SMOOTHING_M: 50,
} as const;

const PLACEHOLDER_API_KEYS = new Set(["", "your_api_key_here", "changeme", "none"]);

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  CORS_ORIGIN: z.string().trim().min(1).default("http://localhost:5173"),
  DB_PATH: z.string().trim().min(1).default("./data/restaurants.db"),
  HF_CACHE_DIR: z.string().trim().min(1).default("./data/cache"),
  LLM_PROVIDER: z.enum(["groq", "openai", "anthropic", "gemini", "mock"]).default("groq"),
  LLM_MODEL: z.string().trim().min(1).default("openai/gpt-oss-120b"),
  GROQ_BASE_URL: z.string().trim().url().default("https://api.groq.com"),
  GROQ_MODEL: z.string().trim().optional().default(""),
  LLM_API_KEY: z.string().trim().optional().default(""),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(8000),
});

export interface AppConfig {
  port: number;
  nodeEnv: "development" | "test" | "production";
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  corsOrigin: string;
  dbPath: string;
  hfCacheDir: string;
  llmProvider: "groq" | "openai" | "anthropic" | "gemini" | "mock";
  llmModel: string;
  groqBaseUrl: string;
  llmApiKey: string;
  llmTimeoutMs: number;
  llmConfigured: boolean;
  budgetThresholds: typeof BUDGET_THRESHOLDS;
  pipeline: typeof PIPELINE_CONSTANTS;
}

export interface LoadConfigOptions {
  warn?: (message: string) => void;
}

/**
 * [2] Loads and validates runtime configuration from environment variables.
 * Missing or placeholder LLM keys degrade gracefully to deterministic fallback mode.
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  options: LoadConfigOptions = {},
): AppConfig {
  const parsed = EnvSchema.parse(env);
  const normalizedKey = parsed.LLM_API_KEY.trim();
  const llmConfigured =
    parsed.LLM_PROVIDER === "mock" || !PLACEHOLDER_API_KEYS.has(normalizedKey.toLowerCase());

  if (!llmConfigured && parsed.NODE_ENV !== "test") {
    const warn = options.warn ?? ((msg: string) => console.warn(msg));
    warn(
      "[config] LLM_API_KEY is missing or a placeholder; server will run in deterministic fallback mode.",
    );
  }

  return {
    port: parsed.PORT,
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    corsOrigin: parsed.CORS_ORIGIN,
    dbPath: parsed.DB_PATH,
    hfCacheDir: parsed.HF_CACHE_DIR,
    llmProvider: parsed.LLM_PROVIDER,
    llmModel: parsed.GROQ_MODEL || parsed.LLM_MODEL,
    groqBaseUrl: parsed.GROQ_BASE_URL,
    llmApiKey: llmConfigured ? normalizedKey : "",
    llmTimeoutMs: parsed.LLM_TIMEOUT_MS,
    llmConfigured,
    budgetThresholds: BUDGET_THRESHOLDS,
    pipeline: PIPELINE_CONSTANTS,
  };
}
