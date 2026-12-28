/**
 * Server Step 2 — Configure Express middleware order: request ID -> Helmet -> CORS -> 16kb JSON -> routes -> errors.
 */
import express, { type Express, type Request, type Response } from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import { createApiRouter, type ApiRouterDependencies } from "./api/routes.js";
import {
  createCorsMiddleware,
  createErrorMiddleware,
  requestIdMiddleware,
} from "./middleware/security.js";

export interface CreateAppOptions extends ApiRouterDependencies {
  corsOrigin?: string;
  logger?: Logger;
}

/**
 * Configures the Express application with security headers, CORS allowlisting,
 * 16kb payload cap, request ID correlation, per-IP rate limiting, and safe error handling.
 */
/** [1] Build and wire the Express application instance. */
export function createApp(options: CreateAppOptions): Express {
  const app = express();
  const allowedOrigin = options.corsOrigin ?? "http://localhost:5173";

  app.disable("x-powered-by");
  app.use(requestIdMiddleware);
  app.use(helmet());
  app.use(createCorsMiddleware(allowedOrigin));
  app.use(express.json({ limit: "16kb" }));

  app.use(
    createApiRouter({
      getRepository: options.getRepository,
      getRecommender: options.getRecommender,
      getMetrics: options.getMetrics,
      rateLimit: options.rateLimit,
    }),
  );

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Not Found" });
  });

  const metrics = options.getMetrics?.() ?? undefined;
  app.use(createErrorMiddleware({ logger: options.logger, metrics }));

  return app;
}
