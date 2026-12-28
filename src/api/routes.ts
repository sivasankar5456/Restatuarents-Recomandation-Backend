/**
 * Server Step 3 — Express REST endpoints: /health, /metrics, /api/v1/metadata, /api/v1/recommendations.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import type { RestaurantRepository } from "../db/repository.js";
import type { RecommenderService } from "../engine/recommender.js";
import type { MetricsTracker } from "../engine/telemetry.js";
import { createRecommendationRateLimiter, type RateLimitOptions } from "../middleware/security.js";
import { RecommendationRequestSchema } from "../models/schemas.js";

export interface ApiRouterDependencies {
  getRepository: () => RestaurantRepository | null;
  getRecommender: () => RecommenderService | null;
  getMetrics?: () => MetricsTracker | null;
  rateLimit?: RateLimitOptions;
}

/** [1] Return 503 if SQLite database hasn't been built yet (`npm run build:db`). */
function unavailableCatalogResponse(res: Response): void {
  res.status(503).json({
    error: "Service Unavailable",
    message:
      "Restaurant catalog database is not initialized. Run `npm run build:db` inside backend/ first.",
  });
}

/**
 * [2] Creates the Express API router exposing /health, /metrics, /api/v1/metadata, and /api/v1/recommendations.
 */
export function createApiRouter(deps: ApiRouterDependencies): Router {
  const router = Router();
  const recommendationLimiter = createRecommendationRateLimiter(deps.rateLimit);

  /** [2.1] GET /health — DB readiness & ingested restaurant count. */
  router.get("/health", (_req: Request, res: Response) => {
    const repository = deps.getRepository();
    if (!repository) {
      res.status(200).json({
        status: "degraded",
        restaurant_count: 0,
        dataset_version: null,
      });
      return;
    }

    try {
      const stats = repository.getHealthStats();
      res.status(200).json({
        status: stats.restaurantCount > 0 ? "ok" : "degraded",
        restaurant_count: stats.restaurantCount,
        dataset_version: stats.datasetVersion,
      });
    } catch {
      res.status(200).json({
        status: "degraded",
        restaurant_count: 0,
        dataset_version: null,
      });
    }
  });

  /** [2.2] GET /metrics — In-memory latency, cache hit rate, and Groq token totals. */
  router.get("/metrics", (_req: Request, res: Response) => {
    const metrics = deps.getMetrics?.();
    if (!metrics) {
      res.status(200).json({ status: "metrics_disabled" });
      return;
    }
    res.status(200).json(metrics.getSnapshot());
  });

  /** [2.3] GET /api/v1/metadata — Locations, zones, cuisines, and budget tiers for UI dropdowns. */
  router.get("/api/v1/metadata", (_req: Request, res: Response, next: NextFunction) => {
    const repository = deps.getRepository();
    if (!repository) {
      unavailableCatalogResponse(res);
      return;
    }

    try {
      const metadata = repository.getMetadata();
      res.status(200).json(metadata);
    } catch (error) {
      next(error);
    }
  });

  /** [2.4] POST /api/v1/recommendations — Validate request with Zod and run recommendation pipeline. */
  router.post(
    "/api/v1/recommendations",
    recommendationLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      const recommender = deps.getRecommender();
      if (!recommender) {
        unavailableCatalogResponse(res);
        return;
      }

      const parsed = RecommendationRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Validation Error",
          message: "Invalid recommendation request parameters.",
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        });
        return;
      }

      try {
        const requestId =
          typeof res.locals.requestId === "string"
            ? res.locals.requestId
            : req.header("x-request-id");
        const result = await recommender.recommend(parsed.data, { requestId });
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
