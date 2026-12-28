/**
 * Pipeline Step 1 (Orchestrator) — Cache -> DB Filter/Relax -> Pre-Score -> Prompt -> Groq -> Ground.
 */
import { LRUCache } from "lru-cache";
import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { RestaurantRepository } from "../db/repository.js";
import type { RecommendationApiResponse, RecommendationRequest } from "../models/schemas.js";
import { groundAndHydrateRecommendations } from "./grounding.js";
import { createLLMClient, type LLMClient, type LLMTokenUsage } from "./llmClient.js";
import { preScoreCandidates } from "./preScorer.js";
import { buildRecommendationPrompt } from "./promptBuilder.js";
import { createDefaultLogger, type MetricsTracker } from "./telemetry.js";

export { createDefaultLogger } from "./telemetry.js";

export interface RecommenderDependencies {
  repository: RestaurantRepository;
  config: AppConfig;
  llmClient?: LLMClient | null;
  logger?: Logger;
  cache?: LRUCache<string, RecommendationApiResponse>;
  metrics?: MetricsTracker;
}

export interface RecommendOptions {
  requestId?: string;
}

/**
 * [1] Builds a canonical cache key for normalized recommendation requests.
 */
export function buildRecommendationCacheKey(request: RecommendationRequest): string {
  const normalizedCuisines = [...request.cuisines]
    .map((c) => c.toLowerCase().trim())
    .filter(Boolean)
    .sort();

  return JSON.stringify({
    location: request.location.toLowerCase().trim(),
    budget: request.budget,
    cuisines: normalizedCuisines,
    min_rating: request.min_rating,
    preferences: request.preferences.toLowerCase().trim(),
    online_order: request.online_order,
    book_table: request.book_table,
    top_k: request.top_k,
  });
}

/**
 * [2] Orchestrates the full recommendation cascade:
 * Location validation -> Filtering & Relaxation -> Pre-Scoring -> Prompt -> LLM -> Grounding & Cache.
 */
export class RecommenderService {
  private readonly repository: RestaurantRepository;
  private readonly config: AppConfig;
  private readonly llmClient: LLMClient | null;
  private readonly logger: Logger;
  private readonly cache: LRUCache<string, RecommendationApiResponse>;
  private readonly metrics?: MetricsTracker;

  constructor(deps: RecommenderDependencies) {
    this.repository = deps.repository;
    this.config = deps.config;
    this.llmClient = deps.llmClient !== undefined ? deps.llmClient : createLLMClient(deps.config);
    this.logger = deps.logger ?? createDefaultLogger(deps.config.logLevel);
    this.metrics = deps.metrics;
    this.cache =
      deps.cache ??
      new LRUCache<string, RecommendationApiResponse>({
        max: 250,
        ttl: 15 * 60 * 1000,
      });
  }

  /** [2.1] Execute 6-stage pipeline: cache -> repository -> preScore -> prompt -> Groq -> grounding. */
  async recommend(
    request: RecommendationRequest,
    options: RecommendOptions = {},
  ): Promise<RecommendationApiResponse> {
    const startedAt = performance.now();
    const cacheKey = buildRecommendationCacheKey(request);

    const cached = this.cache.get(cacheKey);
    if (cached) {
      const totalMs = Math.round((performance.now() - startedAt) * 100) / 100;
      this.metrics?.recordRecommendation({
        cacheHit: true,
        status: cached.status,
        relaxationCount: cached.query_metadata.applied_relaxations.length,
        fallbackUsed: cached.query_metadata.fallback_used,
        dbMs: 0,
        prescoreMs: 0,
        llmMs: 0,
        totalMs,
      });
      this.logger.info(
        {
          requestId: options.requestId,
          cacheHit: true,
          status: cached.status,
          db_ms: 0,
          prescore_ms: 0,
          llm_ms: 0,
          total_ms: totalMs,
        },
        "recommendation_served_from_cache",
      );
      return {
        ...cached,
        query_metadata: {
          ...cached.query_metadata,
          latency_ms: totalMs,
        },
      };
    }

    const dbStart = performance.now();
    const searchResult = this.repository.findCandidates(
      request,
      this.config.pipeline.MIN_CANDIDATES,
    );
    const dbMs = Math.round((performance.now() - dbStart) * 100) / 100;

    if (searchResult.status === "unsupported_location") {
      const unsupported =
        searchResult.locationResolution.kind === "unsupported"
          ? searchResult.locationResolution
          : null;
      const totalMs = Math.round((performance.now() - startedAt) * 100) / 100;

      this.metrics?.recordRecommendation({
        cacheHit: false,
        status: "unsupported_location",
        relaxationCount: 0,
        fallbackUsed: false,
        dbMs,
        prescoreMs: 0,
        llmMs: 0,
        totalMs,
      });
      this.logger.info(
        {
          requestId: options.requestId,
          status: "unsupported_location",
          requestedLocation: request.location,
          db_ms: dbMs,
          prescore_ms: 0,
          llm_ms: 0,
          total_ms: totalMs,
        },
        "recommendation_unsupported_location",
      );

      return {
        status: "unsupported_location",
        message: `Location "${request.location}" is outside our Bengaluru Zomato dataset. Try one of the supported Bengaluru neighborhoods or search city-wide ("Bangalore").`,
        supported_locations: unsupported?.supportedLocations ?? [],
        query_metadata: {
          total_candidates_matched: 0,
          candidates_evaluated_by_llm: 0,
          applied_relaxations: [],
          fallback_used: false,
          latency_ms: totalMs,
        },
        summary: `Location "${request.location}" is not covered in this Bengaluru dataset.`,
        recommendations: [],
      };
    }

    if (searchResult.status === "no_matches" || searchResult.candidates.length === 0) {
      const totalMs = Math.round((performance.now() - startedAt) * 100) / 100;

      this.metrics?.recordRecommendation({
        cacheHit: false,
        status: "no_matches",
        relaxationCount: searchResult.appliedRelaxations.length,
        fallbackUsed: false,
        dbMs,
        prescoreMs: 0,
        llmMs: 0,
        totalMs,
      });
      this.logger.info(
        {
          requestId: options.requestId,
          status: "no_matches",
          appliedRelaxations: searchResult.appliedRelaxations,
          db_ms: dbMs,
          prescore_ms: 0,
          llm_ms: 0,
          total_ms: totalMs,
        },
        "recommendation_no_matches",
      );

      return {
        status: "no_matches",
        message:
          "No restaurants matched even after relaxing constraints. Try broadening your cuisine selection, budget tier, or area.",
        query_metadata: {
          total_candidates_matched: 0,
          candidates_evaluated_by_llm: 0,
          applied_relaxations: searchResult.appliedRelaxations,
          fallback_used: false,
          latency_ms: totalMs,
        },
        summary: "No matching restaurants were found for these filters.",
        recommendations: [],
      };
    }

    const preScoreStart = performance.now();
    const scored = preScoreCandidates(
      searchResult.candidates,
      request,
      searchResult.ftsScores,
      this.config.pipeline.TOP_M_FOR_LLM,
    );
    const preScoredRecords = scored.map((s) => s.record);
    const preScoreMs = Math.round((performance.now() - preScoreStart) * 100) / 100;

    const builtPrompt = buildRecommendationPrompt({
      request,
      candidates: preScoredRecords,
      appliedRelaxations: searchResult.appliedRelaxations,
    });

    let rawLlmText: string | null = null;
    let llmLatencyMs = 0;
    let tokenUsage: LLMTokenUsage | undefined;

    if (this.llmClient) {
      try {
        const llmResult = await this.llmClient.generateRecommendations({
          systemPrompt: builtPrompt.systemPrompt,
          userPrompt: builtPrompt.userPrompt,
          timeoutMs: this.config.llmTimeoutMs,
        });
        rawLlmText = llmResult.rawText;
        llmLatencyMs = llmResult.latencyMs;
        tokenUsage = llmResult.tokenUsage;
      } catch (error) {
        this.logger.warn(
          {
            requestId: options.requestId,
            err: error instanceof Error ? error.message : String(error),
          },
          "llm_call_failed_using_fallback",
        );
      }
    }

    const grounded = groundAndHydrateRecommendations({
      rawLlmText,
      candidates: preScoredRecords,
      request,
      appliedRelaxations: searchResult.appliedRelaxations,
      lookupCanonical: (ids) => this.repository.getByIds(ids),
    });

    const totalMs = Math.round((performance.now() - startedAt) * 100) / 100;

    const response: RecommendationApiResponse = {
      status: "ok",
      query_metadata: {
        total_candidates_matched: searchResult.candidates.length,
        candidates_evaluated_by_llm: this.llmClient ? preScoredRecords.length : 0,
        applied_relaxations: searchResult.appliedRelaxations,
        fallback_used: grounded.fallbackUsed,
        latency_ms: totalMs,
      },
      summary: grounded.summary,
      recommendations: grounded.recommendations,
    };

    // EC-3.8: Never cache fallback/error responses
    if (!grounded.fallbackUsed) {
      this.cache.set(cacheKey, response);
    }

    this.metrics?.recordRecommendation({
      cacheHit: false,
      status: "ok",
      relaxationCount: searchResult.appliedRelaxations.length,
      fallbackUsed: grounded.fallbackUsed,
      dbMs,
      prescoreMs: preScoreMs,
      llmMs: llmLatencyMs,
      totalMs,
      promptTokens: tokenUsage?.promptTokens,
      completionTokens: tokenUsage?.completionTokens,
      totalTokens: tokenUsage?.totalTokens,
    });

    this.logger.info(
      {
        requestId: options.requestId,
        cacheHit: false,
        rawMatchedCount: searchResult.candidates.length,
        preScoredCount: preScoredRecords.length,
        relaxationCount: searchResult.appliedRelaxations.length,
        appliedRelaxations: searchResult.appliedRelaxations,
        db_ms: dbMs,
        prescore_ms: preScoreMs,
        llm_ms: llmLatencyMs,
        tokenUsage,
        rejectedIdsCount: grounded.rejectedIds.length,
        fallbackUsed: grounded.fallbackUsed,
        parseError: grounded.parseError,
        total_ms: totalMs,
      },
      "recommendation_completed",
    );

    return response;
  }
}
