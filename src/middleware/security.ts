/**
 * Server Step 2a — Security middleware: request IDs, CORS allowlist, per-IP rate limiter, safe errors.
 */
import crypto from "node:crypto";
import cors from "cors";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { Logger } from "pino";
import type { MetricsTracker } from "../engine/telemetry.js";

/** [1] Custom 403 error thrown when an HTTP Origin is outside `CORS_ORIGIN`. */
export class CorsForbiddenError extends Error {
  readonly status = 403;

  constructor(origin: string) {
    super(`Origin "${origin}" is not allowed by CORS policy.`);
    this.name = "CorsForbiddenError";
  }
}

export interface RateLimitOptions {
  windowMs?: number;
  max?: number;
}

/**
 * [2] Attaches a sanitized x-request-id (or generates a UUID) to every request/response.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header("x-request-id");
  const isValidIncoming =
    typeof incoming === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(incoming.trim());
  const requestId = isValidIncoming ? incoming.trim() : crypto.randomUUID();

  res.locals.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  next();
}

/**
 * [3] Enforces strict origin allowlisting from CORS_ORIGIN while permitting non-browser calls without Origin.
 */
export function createCorsMiddleware(corsOrigin: string): RequestHandler {
  const allowedOrigins = new Set(
    corsOrigin
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );

  return cors({
    origin(requestOrigin, callback) {
      if (!requestOrigin) {
        callback(null, true);
        return;
      }
      if (allowedOrigins.has("*") || allowedOrigins.has(requestOrigin)) {
        callback(null, true);
        return;
      }
      callback(new CorsForbiddenError(requestOrigin));
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-Request-Id"],
    exposedHeaders: ["X-Request-Id", "Retry-After"],
    optionsSuccessStatus: 204,
  });
}

/**
 * [4] Protects LLM-backed recommendation endpoints with per-IP rate limiting and Retry-After headers.
 */
export function createRecommendationRateLimiter(options: RateLimitOptions = {}): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs ?? 60_000,
    limit: options.max ?? 30,
    standardHeaders: true,
    legacyHeaders: true,
    handler: (_req, res) => {
      res.status(429).json({
        error: "Too Many Requests",
        message: "Rate limit exceeded. Please try again shortly.",
      });
    },
  });
}

/**
 * [5] Sanitizes error responses so stack traces, SQL details, and secrets never leak to HTTP clients.
 */
export function createErrorMiddleware(deps: {
  logger?: Logger;
  metrics?: MetricsTracker;
}): (err: unknown, req: Request, res: Response, next: NextFunction) => void {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const requestId = typeof res.locals.requestId === "string" ? res.locals.requestId : undefined;

    if (err instanceof CorsForbiddenError) {
      res.status(403).json({
        error: "Forbidden",
        message: "Origin is not allowed by CORS policy.",
        request_id: requestId,
      });
      return;
    }

    const httpErr = err as { status?: number; type?: string };
    if (httpErr.status === 413 || httpErr.type === "entity.too.large") {
      res.status(413).json({
        error: "Payload Too Large",
        message: "Request body exceeds the 16kb limit.",
        request_id: requestId,
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      (httpErr.status === 400 || httpErr.type === "entity.parse.failed")
    ) {
      res.status(400).json({
        error: "Malformed JSON",
        message: "Request body must be valid JSON.",
        request_id: requestId,
      });
      return;
    }

    deps.metrics?.recordError();
    deps.logger?.error(
      {
        requestId,
        err: err instanceof Error ? { name: err.name, message: err.message } : String(err),
      },
      "unhandled_api_error",
    );

    res.status(500).json({
      error: "Internal Server Error",
      message: "An unexpected error occurred.",
      request_id: requestId,
    });
  };
}
