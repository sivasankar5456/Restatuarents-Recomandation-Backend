import { Writable } from "node:stream";
import type Database from "better-sqlite3";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { RestaurantRepository } from "../src/db/repository.js";
import { initializeSchema, openDatabase, replaceCatalog } from "../src/db/schema.js";
import type { LLMClient } from "../src/engine/llmClient.js";
import { RecommenderService } from "../src/engine/recommender.js";
import { createDefaultLogger, MetricsTracker } from "../src/engine/telemetry.js";
import type { RestaurantRecord } from "../src/models/schemas.js";

function makeRecord(id: string, name: string): RestaurantRecord {
  return {
    id,
    name,
    location: "Koramangala 5th Block",
    city_zone: "BTM",
    address: "93/A, 5th Block",
    url: null,
    phone: null,
    cuisines: ["Italian"],
    rest_types: ["Casual Dining"],
    listed_types: ["Dine-out"],
    rating: 4.5,
    is_new: false,
    votes: 1200,
    cost_for_two: 900,
    budget_tier: "medium",
    online_order: true,
    book_table: true,
    dish_liked: ["Pasta"],
    review_highlights: "Great Italian dining.",
    quality_score: 4.46,
  };
}

describe("Phase 6 Security Hardening & Observability", () => {
  let db: Database.Database;
  let repository: RestaurantRepository;

  beforeEach(() => {
    db = openDatabase(":memory:", { wal: false });
    initializeSchema(db);
    replaceCatalog(
      db,
      [
        makeRecord("r1", "Chianti"),
        makeRecord("r2", "Truffles"),
        makeRecord("r3", "Onesta"),
        makeRecord("r4", "Pasta Street"),
        makeRecord("r5", "Bistro Claytopia"),
      ],
      {
        datasetVersion: "hardening-test-v1",
        rawRowCount: 5,
        deduplicatedRowCount: 5,
        ingestedAt: "2026-12-17T00:00:00Z",
      },
    );
    repository = new RestaurantRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  it("enforces helmet headers, request-id correlation, and CORS origin allowlisting (EC-6.2, EC-6.4)", async () => {
    const config = loadConfig({ NODE_ENV: "test", LLM_API_KEY: "" });
    const recommender = new RecommenderService({
      repository,
      config,
      logger: createDefaultLogger("silent"),
    });

    const app = createApp({
      getRepository: () => repository,
      getRecommender: () => recommender,
      corsOrigin: "http://localhost:5173",
    });

    // Allowed origin + auto-generated X-Request-Id + Helmet headers
    const allowedRes = await request(app).get("/health").set("Origin", "http://localhost:5173");
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(allowedRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(allowedRes.headers["x-powered-by"]).toBeUndefined();
    expect(allowedRes.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/i);

    // Preserved incoming x-request-id
    const echoedRes = await request(app).get("/health").set("X-Request-Id", "trace-abc-123");
    expect(echoedRes.headers["x-request-id"]).toBe("trace-abc-123");

    // Disallowed origin rejected cleanly with 403
    const blockedRes = await request(app)
      .get("/api/v1/metadata")
      .set("Origin", "https://evil.example.com");
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.error).toBe("Forbidden");
  });

  it("rejects payloads larger than 16kb with 413 Payload Too Large (EC-6.2)", async () => {
    const config = loadConfig({ NODE_ENV: "test", LLM_API_KEY: "" });
    const recommender = new RecommenderService({
      repository,
      config,
      logger: createDefaultLogger("silent"),
    });

    const app = createApp({
      getRepository: () => repository,
      getRecommender: () => recommender,
    });

    const oversizedBody = JSON.stringify({
      location: "Koramangala",
      preferences: "x".repeat(25_000),
    });

    const res = await request(app)
      .post("/api/v1/recommendations")
      .set("Content-Type", "application/json")
      .send(oversizedBody);

    expect(res.status).toBe(413);
    expect(res.body.error).toBe("Payload Too Large");
  });

  it("enforces per-IP rate limiting with 429 and Retry-After without invoking LLM (EC-6.1)", async () => {
    const mockClient: LLMClient = {
      generateRecommendations: vi.fn().mockResolvedValue({
        rawText: JSON.stringify({
          summary: "Top pick.",
          recommendations: [
            {
              restaurant_id: "r1",
              rank: 1,
              fit_tags: ["Top"],
              explanation: "Great.",
            },
          ],
        }),
        model: "openai/gpt-oss-120b",
        provider: "groq",
        latencyMs: 50,
      }),
    };

    const config = loadConfig({ NODE_ENV: "test", LLM_API_KEY: "test-key" });
    const recommender = new RecommenderService({
      repository,
      config,
      llmClient: mockClient,
      logger: createDefaultLogger("silent"),
    });

    const app = createApp({
      getRepository: () => repository,
      getRecommender: () => recommender,
      rateLimit: { windowMs: 60_000, max: 2 },
    });

    const res1 = await request(app)
      .post("/api/v1/recommendations")
      .send({ location: "Koramangala", top_k: 1 });
    const res2 = await request(app)
      .post("/api/v1/recommendations")
      .send({ location: "Indiranagar", top_k: 1 });
    const res3 = await request(app)
      .post("/api/v1/recommendations")
      .send({ location: "Koramangala", budget: "low", top_k: 1 });

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res3.status).toBe(429);
    expect(res3.headers["retry-after"]).toBeDefined();
    expect(res3.body.error).toBe("Too Many Requests");
    expect(mockClient.generateRecommendations).toHaveBeenCalledTimes(1);
  });

  it("redacts secrets in pino logs, emits stage timings, exposes /metrics, and sanitizes 500 errors (EC-6.3, EC-6.4)", async () => {
    const logLines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString("utf8"));
        cb();
      },
    });

    const logger = createDefaultLogger("info", stream);
    const metrics = new MetricsTracker();

    // Verify direct redaction of secret fields
    logger.info(
      {
        requestId: "redact-check",
        apiKey: "gsk_super_secret_key",
        nested: { LLM_API_KEY: "another_secret", authorization: "Bearer secret" },
      },
      "secret_redaction_probe",
    );

    const mockClient: LLMClient = {
      generateRecommendations: vi.fn().mockResolvedValue({
        rawText: JSON.stringify({
          summary: "Top Italian pick.",
          recommendations: [
            {
              restaurant_id: "r1",
              rank: 1,
              fit_tags: ["Top"],
              explanation: "Chianti matches.",
            },
          ],
        }),
        model: "openai/gpt-oss-120b",
        provider: "groq",
        tokenUsage: { promptTokens: 200, completionTokens: 60, totalTokens: 260 },
        latencyMs: 95,
      }),
    };

    const config = loadConfig({ NODE_ENV: "test", LLM_API_KEY: "test-key" });
    const recommender = new RecommenderService({
      repository,
      config,
      llmClient: mockClient,
      logger,
      metrics,
    });

    const brokenRecommender = {
      recommend: vi.fn().mockRejectedValue(new Error("Internal SQL detail leaked?")),
    } as unknown as RecommenderService;

    let useBroken = false;
    const app = createApp({
      getRepository: () => repository,
      getRecommender: () => (useBroken ? brokenRecommender : recommender),
      getMetrics: () => metrics,
      logger,
    });

    const okRes = await request(app)
      .post("/api/v1/recommendations")
      .set("X-Request-Id", "obs-req-1")
      .send({ location: "Koramangala", top_k: 1 });
    expect(okRes.status).toBe(200);

    useBroken = true;
    const errRes = await request(app)
      .post("/api/v1/recommendations")
      .set("X-Request-Id", "obs-err-1")
      .send({ location: "Koramangala", top_k: 1 });
    expect(errRes.status).toBe(500);
    expect(errRes.body).toEqual({
      error: "Internal Server Error",
      message: "An unexpected error occurred.",
      request_id: "obs-err-1",
    });
    expect(JSON.stringify(errRes.body)).not.toContain("SQL");

    const metricsRes = await request(app).get("/metrics");
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.body.total_requests).toBe(1);
    expect(metricsRes.body.error_count).toBe(1);
    expect(metricsRes.body.llm_tokens.total).toBe(260);
    expect(typeof metricsRes.body.latency_avg_ms.db_ms).toBe("number");

    const rawLogsText = logLines.join("\n");
    expect(rawLogsText).not.toContain("gsk_super_secret_key");
    expect(rawLogsText).not.toContain("another_secret");
    expect(rawLogsText).not.toContain("Bearer secret");
    expect(rawLogsText).toContain("[Redacted]");

    const completedLog = logLines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((entry) => entry.msg === "recommendation_completed");
    expect(completedLog).toMatchObject({
      requestId: "obs-req-1",
    });
    expect(typeof completedLog?.db_ms).toBe("number");
    expect(typeof completedLog?.prescore_ms).toBe("number");
    expect(typeof completedLog?.llm_ms).toBe("number");
    expect(typeof completedLog?.total_ms).toBe("number");
  });
});
