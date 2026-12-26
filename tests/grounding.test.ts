import { Writable } from "node:stream";
import type Database from "better-sqlite3";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { RestaurantRepository } from "../src/db/repository.js";
import { initializeSchema, openDatabase, replaceCatalog } from "../src/db/schema.js";
import {
  groundAndHydrateRecommendations,
  stripMarkdownJsonFences,
} from "../src/engine/grounding.js";
import type { LLMClient } from "../src/engine/llmClient.js";
import { RecommenderService } from "../src/engine/recommender.js";
import { RecommendationRequestSchema, type RestaurantRecord } from "../src/models/schemas.js";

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
    review_highlights: "Family friendly seating and quick service.",
    quality_score: 4.48,
    ...overrides,
  };
}

describe("groundAndHydrateRecommendations", () => {
  const candidates: RestaurantRecord[] = [
    makeRecord({
      id: "rest_1",
      name: "Chianti",
      rating: 4.6,
      cost_for_two: 1100,
      quality_score: 4.58,
    }),
    makeRecord({
      id: "rest_2",
      name: "Truffles",
      rating: 4.7,
      cost_for_two: 900,
      quality_score: 4.69,
    }),
    makeRecord({
      id: "rest_3",
      name: "Bistro Claytopia",
      rating: 4.3,
      cost_for_two: 1000,
      quality_score: 4.28,
    }),
    makeRecord({
      id: "rest_4",
      name: "Pasta Street",
      rating: 4.2,
      cost_for_two: 1050,
      quality_score: 4.18,
    }),
    makeRecord({
      id: "rest_5",
      name: "Onesta",
      rating: 4.1,
      cost_for_two: 700,
      quality_score: 4.08,
    }),
  ];

  const request = RecommendationRequestSchema.parse({
    location: "Koramangala",
    budget: "medium",
    cuisines: ["Italian"],
    min_rating: 4.0,
    top_k: 5,
  });

  it("strips hallucinated IDs, deduplicates repeats, and hydrates canonical DB fields (EC-3.1, EC-3.2, EC-3.3, EC-3.5, EC-3.7)", () => {
    const rawLlmText = JSON.stringify({
      summary: "Top Italian choices in Koramangala.",
      recommendations: [
        {
          restaurant_id: "rest_fake99",
          rank: 1,
          fit_tags: ["Hallucinated"],
          explanation: "Joe's Pizza NYC is awesome.",
        },
        {
          restaurant_id: "rest_1",
          rank: 2,
          fit_tags: ["Family-Friendly"],
          explanation: "Chianti offers authentic Italian dining.",
        },
        {
          restaurant_id: "rest_1",
          rank: 3,
          fit_tags: ["Duplicate"],
          explanation: "Duplicate entry should be ignored.",
        },
        {
          restaurant_id: "rest_2",
          rank: 4,
          fit_tags: ["Popular"],
          explanation: "Truffles is great for casual dining.",
        },
      ],
    });

    const result = groundAndHydrateRecommendations({
      rawLlmText,
      candidates,
      request,
      appliedRelaxations: [],
    });

    expect(result.rejectedIds).toEqual(["rest_fake99"]);
    expect(result.fallbackUsed).toBe(true); // backfilled slots 3..5 deterministically
    expect(result.recommendations).toHaveLength(5);
    expect(result.recommendations[0]?.id).toBe("rest_1");
    expect(result.recommendations[0]?.name).toBe("Chianti");
    expect(result.recommendations[0]?.rating).toBe(4.6);
    expect(result.recommendations[0]?.cost_for_two).toBe(1100);
    expect(result.recommendations[1]?.id).toBe("rest_2");
    expect(result.recommendations.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(result.recommendations.map((r) => r.id)).size).toBe(5);
  });

  it("strips markdown JSON code fences cleanly and rejects broken JSON via fallback (EC-3.4)", () => {
    const fenced = [
      "```json",
      JSON.stringify({
        summary: "Fenced summary.",
        recommendations: [
          {
            restaurant_id: "rest_1",
            rank: 1,
            fit_tags: ["Great"],
            explanation: "Good fit.",
          },
        ],
      }),
      "```",
    ].join("\n");

    expect(stripMarkdownJsonFences(fenced)).toContain('"Fenced summary."');
    const validFromFence = groundAndHydrateRecommendations({
      rawLlmText: fenced,
      candidates,
      request: { ...request, top_k: 1 },
      appliedRelaxations: [],
    });
    expect(validFromFence.fallbackUsed).toBe(false);
    expect(validFromFence.recommendations[0]?.id).toBe("rest_1");

    const broken = groundAndHydrateRecommendations({
      rawLlmText: '{"summary": "cut off',
      candidates,
      request,
      appliedRelaxations: [],
    });
    expect(broken.fallbackUsed).toBe(true);
    expect(broken.parseError).toBeDefined();
    expect(broken.recommendations).toHaveLength(5);
  });
});

describe("RecommenderService", () => {
  let db: Database.Database;
  let repository: RestaurantRepository;

  beforeEach(() => {
    db = openDatabase(":memory:", { wal: false });
    initializeSchema(db);

    const rows: RestaurantRecord[] = [
      makeRecord({
        id: "r1",
        name: "Chianti",
        rating: 4.6,
        cost_for_two: 1100,
        quality_score: 4.58,
      }),
      makeRecord({
        id: "r2",
        name: "Truffles",
        rating: 4.7,
        cost_for_two: 900,
        quality_score: 4.69,
      }),
      makeRecord({ id: "r3", name: "Onesta", rating: 4.1, cost_for_two: 700, quality_score: 4.08 }),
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
      datasetVersion: "test-v1",
      rawRowCount: 5,
      deduplicatedRowCount: 5,
      ingestedAt: "2026-12-11T00:00:00Z",
    });

    repository = new RestaurantRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  it("caches successful grounded responses, avoids caching fallback errors, and logs structured telemetry (EC-3.6, EC-3.8)", async () => {
    const logLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString("utf8"));
        cb();
      },
    });
    const logger = pino({ level: "info" }, logStream);

    const mockClient: LLMClient = {
      generateRecommendations: vi.fn().mockResolvedValue({
        rawText: JSON.stringify({
          summary: "Top two picks in Koramangala.",
          recommendations: [
            {
              restaurant_id: "r2",
              rank: 1,
              fit_tags: ["Top Rated"],
              explanation: "Truffles matches medium budget.",
            },
            {
              restaurant_id: "r1",
              rank: 2,
              fit_tags: ["Family-Friendly"],
              explanation: "Chianti is great for Italian dining.",
            },
          ],
        }),
        model: "llama-3.3-70b-versatile",
        provider: "groq",
        tokenUsage: { promptTokens: 420, completionTokens: 110, totalTokens: 530 },
        latencyMs: 310,
      }),
    };

    const config = loadConfig({ NODE_ENV: "test", LLM_API_KEY: "test-key" });
    const service = new RecommenderService({
      repository,
      config,
      llmClient: mockClient,
      logger,
    });

    const req = RecommendationRequestSchema.parse({
      location: "Koramangala",
      budget: "medium",
      cuisines: ["Italian"],
      top_k: 2,
    });

    const first = await service.recommend(req, { requestId: "req-1" });
    const second = await service.recommend(req, { requestId: "req-2" });

    expect(first.status).toBe("ok");
    expect(first.query_metadata.fallback_used).toBe(false);
    expect(first.recommendations.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(second.recommendations.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(mockClient.generateRecommendations).toHaveBeenCalledTimes(1);

    const parsedLogs = logLines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsedLogs[0]).toMatchObject({
      requestId: "req-1",
      cacheHit: false,
      rawMatchedCount: 5,
      preScoredCount: 5,
      relaxationCount: 0,
      fallbackUsed: false,
    });
    expect(parsedLogs[1]).toMatchObject({
      requestId: "req-2",
      cacheHit: true,
    });

    // Now simulate LLM timeout/failure -> deterministic fallback + NOT cached (EC-3.6, EC-3.8)
    const failingClient: LLMClient = {
      generateRecommendations: vi.fn().mockRejectedValue(new Error("Groq timeout")),
    };
    const fallbackService = new RecommenderService({
      repository,
      config,
      llmClient: failingClient,
      logger,
    });

    const fallbackReq = RecommendationRequestSchema.parse({
      location: "Koramangala",
      cuisines: ["Italian"],
      top_k: 3,
    });

    const fb1 = await fallbackService.recommend(fallbackReq);
    const fb2 = await fallbackService.recommend(fallbackReq);

    expect(fb1.status).toBe("ok");
    expect(fb1.query_metadata.fallback_used).toBe(true);
    expect(fb1.recommendations).toHaveLength(3);
    expect(fb2.query_metadata.fallback_used).toBe(true);
    expect(failingClient.generateRecommendations).toHaveBeenCalledTimes(2);
  });

  it("handles unsupported_location cleanly without invoking LLM", async () => {
    const mockClient: LLMClient = {
      generateRecommendations: vi.fn(),
    };
    const config = loadConfig({ NODE_ENV: "test", LLM_API_KEY: "test-key" });
    const service = new RecommenderService({ repository, config, llmClient: mockClient });

    const res = await service.recommend(
      RecommendationRequestSchema.parse({ location: "Delhi", cuisines: ["North Indian"] }),
    );

    expect(res.status).toBe("unsupported_location");
    expect(res.recommendations).toEqual([]);
    expect(res.supported_locations?.length).toBeGreaterThan(0);
    expect(mockClient.generateRecommendations).not.toHaveBeenCalled();
  });
});
