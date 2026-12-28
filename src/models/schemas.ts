/**
 * Core Contracts — Zod schemas for API requests, DB records, Groq JSON output, and API responses.
 */
import { z } from "zod";
import { PIPELINE_CONSTANTS } from "../config.js";

export const BudgetTierSchema = z.enum(["low", "medium", "high"]);
export type BudgetTier = z.infer<typeof BudgetTierSchema>;

export const BudgetFilterSchema = z.enum(["low", "medium", "high", "any"]);
export type BudgetFilter = z.infer<typeof BudgetFilterSchema>;

const TrimmedStringListSchema = z
  .array(z.string())
  .transform((items) => items.map((item) => item.trim()).filter((item) => item.length > 0));

/** [1] Incoming frontend search request validation & defaults. */
export const RecommendationRequestSchema = z.object({
  location: z
    .string()
    .transform((value) => value.trim())
    .optional()
    .default(""),
  budget: BudgetFilterSchema.optional().default("any"),
  cuisines: TrimmedStringListSchema.optional().default([]),
  min_rating: z.number().min(0).max(5).optional().default(0),
  preferences: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().max(PIPELINE_CONSTANTS.MAX_PREFERENCES_LENGTH))
    .optional()
    .default(""),
  online_order: z.boolean().nullable().optional().default(null),
  book_table: z.boolean().nullable().optional().default(null),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(PIPELINE_CONSTANTS.MAX_TOP_K)
    .optional()
    .default(PIPELINE_CONSTANTS.DEFAULT_TOP_K),
});

export type RecommendationRequest = z.infer<typeof RecommendationRequestSchema>;

/** [2] Canonical cleaned restaurant row stored in SQLite. */
export const RestaurantRecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  location: z.string().min(1),
  city_zone: z.string().nullable(),
  address: z.string().nullable(),
  url: z.string().nullable(),
  phone: z.string().nullable(),
  cuisines: z.array(z.string()),
  rest_types: z.array(z.string()),
  listed_types: z.array(z.string()),
  rating: z.number().min(0).max(5).nullable(),
  is_new: z.boolean(),
  votes: z.number().int().min(0),
  cost_for_two: z.number().int().min(0).nullable(),
  budget_tier: BudgetTierSchema.nullable(),
  online_order: z.boolean(),
  book_table: z.boolean(),
  dish_liked: z.array(z.string()),
  review_highlights: z.string().nullable(),
  quality_score: z.number().min(0),
});

export type RestaurantRecord = z.infer<typeof RestaurantRecordSchema>;

/** [3] Strict JSON shape Groq must return (IDs + summary + explanations). */
export const LLMRecommendationItemSchema = z.object({
  restaurant_id: z.string().min(1),
  rank: z.number().int().min(1),
  fit_tags: z.array(z.string().trim().min(1)).default([]),
  explanation: z.string().trim().min(1),
});

export const LLMRecommendationResponseSchema = z.object({
  summary: z.string().trim().min(1),
  recommendations: z.array(LLMRecommendationItemSchema),
});

export type LLMRecommendationItem = z.infer<typeof LLMRecommendationItemSchema>;
export type LLMRecommendationResponse = z.infer<typeof LLMRecommendationResponseSchema>;

/** [4] Grounded API response payload sent back to the frontend. */
export const RecommendationItemSchema = z.object({
  rank: z.number().int().min(1),
  id: z.string().min(1),
  name: z.string().min(1),
  location: z.string().min(1),
  address: z.string().nullable(),
  url: z.string().nullable(),
  cuisines: z.array(z.string()),
  rest_type: z.array(z.string()),
  rating: z.number().min(0).max(5).nullable(),
  is_new: z.boolean(),
  votes: z.number().int().min(0),
  cost_for_two: z.number().int().min(0).nullable(),
  online_order: z.boolean(),
  book_table: z.boolean(),
  dish_liked: z.array(z.string()),
  fit_tags: z.array(z.string()),
  explanation: z.string().min(1),
});

export type RecommendationItem = z.infer<typeof RecommendationItemSchema>;

export const RecommendationStatusSchema = z.enum(["ok", "no_matches", "unsupported_location"]);

export const RecommendationApiResponseSchema = z.object({
  status: RecommendationStatusSchema,
  message: z.string().optional(),
  supported_locations: z.array(z.string()).optional(),
  query_metadata: z.object({
    total_candidates_matched: z.number().int().min(0),
    candidates_evaluated_by_llm: z.number().int().min(0),
    applied_relaxations: z.array(z.string()),
    fallback_used: z.boolean(),
    latency_ms: z.number().min(0),
  }),
  summary: z.string(),
  recommendations: z.array(RecommendationItemSchema),
});

export type RecommendationApiResponse = z.infer<typeof RecommendationApiResponseSchema>;

/** [5] Metadata (/api/v1/metadata) and Health (/health) response schemas. */
export const MetadataResponseSchema = z.object({
  locations: z.array(
    z.object({
      name: z.string(),
      count: z.number().int().min(0),
    }),
  ),
  city_zones: z.array(z.string()),
  cuisines: z.array(z.string()),
  budget_tiers: z.object({
    low: z.object({ max: z.number().int() }),
    medium: z.object({ min: z.number().int(), max: z.number().int() }),
    high: z.object({ min: z.number().int() }),
  }),
});

export type MetadataResponse = z.infer<typeof MetadataResponseSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  restaurant_count: z.number().int().min(0),
  dataset_version: z.string().nullable(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
