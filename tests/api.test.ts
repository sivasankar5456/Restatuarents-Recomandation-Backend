import type Database from "better-sqlite3";
import pino from "pino";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { formatCliOutput, parseCliArgs, runCli } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { RestaurantRepository } from "../src/db/repository.js";
import { initializeSchema, openDatabase, replaceCatalog } from "../src/db/schema.js";
import type { LLMClient } from "../src/engine/llmClient.js";
import { RecommenderService } from "../src/engine/recommender.js";
import {
  HealthResponseSchema,
  MetadataResponseSchema,
  RecommendationApiResponseSchema,
  type RestaurantRecord,
} from "../src/models/schemas.js";

function makeRecord(
  overrides: Partial<RestaurantRecord> & { id: string; name: string },
): RestaurantRecord {
  return {
    location: "Koramangala 5th Block",
    city_zone: "BTM",
    address: "93/A, 5th Block, Koramangala",
    url: "https://www.zomato.com/bangalore/test",
    phone: "0801234567",
    cuisines: ["Italian", "Cafe"],
    rest_types: ["Casual Dining"],
    listed_types: ["Dine-out"],
    rating: 4.5,
    is_new: false,
    votes: 1800,
    cost_for_two: 950,
    budget_tier: "medium",
    online_order: true,
    book_table: true,
    dish_liked: ["Wood Fired Pizza", "Pasta"],
    review_highlights: "Family friendly seating.",
    quality_score: 4.48,
    ...overrides,
  };
}

describe("HTTP REST API", () => {
  let db: Database.Database;
  let repository: RestaurantRepository;
  let recommender: RecommenderService;

  beforeEach(() => {
    db = openDatabase(":memory:", { wal: false });
    initializeSchema(db);

    const rows: RestaurantRecord[] = [
      makeRecord({
        id: "r1",
        name: "Chianti",
        rating: 4.7,
        cost_for_two: 1100,
        quality_score: 4.65,
      }),
      makeRecord({
        id: "r2",
        name: "Truffles",
        rating: 4.7,
        cost_for_two: 900,
        quality_score: 4.69,
      }),
      makeRecord({ id: "r3", name: "Onesta", rating: 4.2, cost_for_two: 700, quality_score: 4.18 }),
      makeRecord({
        id: "r4",
        name: "Pasta Street",
        rating: 4.3,
        cost_for_two: 1000,
        quality_score: 4.28,
      }),
      makeRecord({
        id: "r5",
        name: "Bistro Claytopia",
        rating: 4.4,
        cost_for_two: 1050,
        quality_score: 4.38,
      }),
    ];

    replaceCatalog(db, rows, {
      datasetVersion: "test-api-v1",
      rawRowCount: 5,
      deduplicatedRowCount: 5,
      ingestedAt: "2026-12-12T00:00:00Z",
    });

    repository = new RestaurantRepository(db);
    const mockClient: LLMClient = {
      generateRecommendations: vi.fn().mockResolvedValue({
        rawText: JSON.stringify({
          summary: "Top Italian choices in Koramangala.",
          recommendations: [
            {
              restaurant_id: "r1",
              rank: 1,
              fit_tags: ["Family-Friendly", "Top Rated"],
              explanation: "Chianti serves Italian at INR 1100 with table booking.",
            },
            {
              restaurant_id: "r2",
              rank: 2,
              fit_tags: ["Popular"],
              explanation: "Truffles is rated 4.7/5 in Koramangala.",
            },
          ],
        }),
        model: "openai/gpt-oss-120b",
        provider: "groq",
        latencyMs: 120,
      }),
    };

    recommender = new RecommenderService({
      repository,
      config: loadConfig({ NODE_ENV: "test", LLM_API_KEY: "test-key" }),
      llmClient: mockClient,
      logger: pino({ level: "silent" }),
    });
  });

  afterEach(() => {
    db.close();
  });

  it("serves /health and /api/v1/metadata when catalog is loaded", async () => {
    const app = createApp({
      getRepository: () => repository,
      getRecommender: () => recommender,
    });

    const healthRes = await request(app).get("/health");
    expect(healthRes.status).toBe(200);
    const health = HealthResponseSchema.parse(healthRes.body);
    expect(health).toEqual({
      status: "ok",
      restaurant_count: 5,
      dataset_version: "test-api-v1",
    });

    const metaRes = await request(app).get("/api/v1/metadata");
    expect(metaRes.status).toBe(200);
    const meta = MetadataResponseSchema.parse(metaRes.body);
    expect(meta.locations[0]?.name).toBe("Koramangala 5th Block");
    expect(meta.cuisines).toEqual(["Cafe", "Italian"]);
  });

  it("serves grounded recommendations and unsupported_location cleanly on POST /api/v1/recommendations", async () => {
    const app = createApp({
      getRepository: () => repository,
      getRecommender: () => recommender,
    });

    const okRes = await request(app)
      .post("/api/v1/recommendations")
      .send({
        location: "Koramangala",
        budget: "medium",
        cuisines: ["Italian"],
        min_rating: 4.0,
        top_k: 2,
      });
    expect(okRes.status).toBe(200);
    const parsedOk = RecommendationApiResponseSchema.parse(okRes.body);
    expect(parsedOk.status).toBe("ok");
    expect(parsedOk.recommendations.map((r) => r.id)).toEqual(["r1", "r2"]);

    const unsupportedRes = await request(app)
      .post("/api/v1/recommendations")
      .send({ location: "Delhi", cuisines: ["Italian"] });
    expect(unsupportedRes.status).toBe(200);
    const parsedUnsupported = RecommendationApiResponseSchema.parse(unsupportedRes.body);
    expect(parsedUnsupported.status).toBe("unsupported_location");
    expect(parsedUnsupported.supported_locations?.length).toBeGreaterThan(0);
  });

  it("returns 400 JSON without stack traces for invalid parameters and malformed JSON (EC-4.1)", async () => {
    const app = createApp({
      getRepository: () => repository,
      getRecommender: () => recommender,
    });

    const invalidParamRes = await request(app)
      .post("/api/v1/recommendations")
      .send({ top_k: 0, min_rating: 9 });
    expect(invalidParamRes.status).toBe(400);
    expect(invalidParamRes.body.error).toBe("Validation Error");
    expect(JSON.stringify(invalidParamRes.body)).not.toContain("node_modules");

    const malformedJsonRes = await request(app)
      .post("/api/v1/recommendations")
      .set("Content-Type", "application/json")
      .send('{"location": "Koramangala"');
    expect(malformedJsonRes.status).toBe(400);
    expect(malformedJsonRes.body.error).toBe("Malformed JSON");
    expect(JSON.stringify(malformedJsonRes.body)).not.toContain("SyntaxError");
  });

  it("reports degraded /health and 503 on metadata/recommendations when DB is missing (EC-4.2)", async () => {
    const app = createApp({
      getRepository: () => null,
      getRecommender: () => null,
    });

    const healthRes = await request(app).get("/health");
    expect(healthRes.status).toBe(200);
    expect(healthRes.body).toEqual({
      status: "degraded",
      restaurant_count: 0,
      dataset_version: null,
    });

    const metaRes = await request(app).get("/api/v1/metadata");
    expect(metaRes.status).toBe(503);

    const recRes = await request(app)
      .post("/api/v1/recommendations")
      .send({ location: "Koramangala" });
    expect(recRes.status).toBe(503);
  });
});

describe("CLI UI helpers", () => {
  it("parses valid CLI flags and formats grounded output cleanly", () => {
    const parsed = parseCliArgs([
      "--location",
      "Koramangala",
      "--budget",
      "medium",
      "--cuisine",
      "Italian,Cafe",
      "--min-rating",
      "4.0",
      "--prefs",
      "family-friendly",
      "--book-table",
      "--top-k",
      "3",
    ]);

    expect(parsed.request).toEqual({
      location: "Koramangala",
      budget: "medium",
      cuisines: ["Italian", "Cafe"],
      min_rating: 4,
      preferences: "family-friendly",
      online_order: null,
      book_table: true,
      top_k: 3,
    });

    const formatted = formatCliOutput({
      status: "ok",
      query_metadata: {
        total_candidates_matched: 5,
        candidates_evaluated_by_llm: 5,
        applied_relaxations: [],
        fallback_used: false,
        latency_ms: 120,
      },
      summary: "Top picks.",
      recommendations: [
        {
          rank: 1,
          id: "r1",
          name: "Chianti",
          location: "Koramangala 5th Block",
          address: "93/A",
          url: null,
          cuisines: ["Italian"],
          rest_type: ["Casual Dining"],
          rating: 4.7,
          is_new: false,
          votes: 1800,
          cost_for_two: 1100,
          online_order: true,
          book_table: true,
          dish_liked: ["Pasta"],
          fit_tags: ["Top Rated"],
          explanation: "Great Italian food.",
        },
      ],
    });

    expect(formatted).toContain("1. Chianti — Koramangala 5th Block");
    expect(formatted).toContain("₹1100 for two");
  });

  it("prints error to stderr and exits 1 for invalid flags or unreachable --api-url (EC-4.3)", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];

    const badFlagCode = await runCli(["--min-rating", "abc"], {
      stdout: (m) => stdout.push(m),
      stderr: (m) => stderr.push(m),
    });
    expect(badFlagCode).toBe(1);
    expect(stderr[0]).toContain("Invalid numeric value for --min-rating");

    const unreachableCode = await runCli(
      ["--location", "Koramangala", "--api-url", "http://127.0.0.1:59999"],
      {
        stdout: (m) => stdout.push(m),
        stderr: (m) => stderr.push(m),
      },
    );
    expect(unreachableCode).toBe(1);
    expect(stderr.length).toBeGreaterThanOrEqual(2);
  });
});
