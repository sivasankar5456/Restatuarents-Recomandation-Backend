import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatCliOutput } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { RestaurantRepository } from "../src/db/repository.js";
import { initializeSchema, openDatabase, replaceCatalog } from "../src/db/schema.js";
import type { LLMClient } from "../src/engine/llmClient.js";
import { RecommenderService } from "../src/engine/recommender.js";
import { createDefaultLogger } from "../src/engine/telemetry.js";
import { RecommendationRequestSchema, type RestaurantRecord } from "../src/models/schemas.js";

function makeVenue(
  overrides: Partial<RestaurantRecord> & { id: string; name: string },
): RestaurantRecord {
  return {
    location: "Koramangala 5th Block",
    city_zone: "BTM",
    address: "100 Feet Road",
    url: "https://www.zomato.com/bangalore/test",
    phone: "0801234",
    cuisines: ["Italian"],
    rest_types: ["Casual Dining"],
    listed_types: ["Dine-out"],
    rating: 4.3,
    is_new: false,
    votes: 900,
    cost_for_two: 900,
    budget_tier: "medium",
    online_order: true,
    book_table: true,
    dish_liked: ["Pasta"],
    review_highlights: "Great atmosphere.",
    quality_score: 4.25,
    ...overrides,
  };
}

describe("Phase 7 Persona-Driven E2E Regression Flows (P1-P5)", () => {
  let db: Database.Database;
  let repository: RestaurantRepository;

  beforeEach(() => {
    db = openDatabase(":memory:", { wal: false });
    initializeSchema(db);

    const catalog: RestaurantRecord[] = [
      makeVenue({
        id: "p1_s1",
        name: "Sri Udupi Park",
        location: "Indiranagar",
        city_zone: "Indiranagar",
        cuisines: ["South Indian"],
        rest_types: ["Quick Bites"],
        rating: 4.2,
        votes: 781,
        cost_for_two: 300,
        budget_tier: "low",
        online_order: true,
        book_table: false,
        dish_liked: ["Masala Dosa", "Filter Coffee"],
        review_highlights: "Quick service and tasty breakfast.",
        quality_score: 4.18,
      }),
      makeVenue({
        id: "p2_f1",
        name: "Chianti",
        location: "Koramangala 5th Block",
        city_zone: "BTM",
        cuisines: ["Italian"],
        rest_types: ["Casual Dining"],
        rating: 4.7,
        votes: 4872,
        cost_for_two: 1100,
        budget_tier: "medium",
        book_table: true,
        dish_liked: ["Pasta", "Tiramisu"],
        review_highlights: "Ideal for family dinner and comfortable seating.",
        quality_score: 4.69,
      }),
      makeVenue({
        id: "p2_f2",
        name: "Onesta",
        location: "Koramangala 4th Block",
        city_zone: "Koramangala 4th Block",
        cuisines: ["Italian", "Pizza"],
        rest_types: ["Casual Dining"],
        rating: 4.4,
        votes: 9085,
        cost_for_two: 600,
        budget_tier: "medium",
        book_table: true,
        quality_score: 4.39,
      }),
      makeVenue({
        id: "p3_d1",
        name: "Hype Lounge",
        location: "MG Road",
        city_zone: "Brigade Road",
        cuisines: ["Continental", "Finger Food"],
        rest_types: ["Lounge", "Fine Dining"],
        rating: 4.5,
        votes: 1400,
        cost_for_two: 2600,
        budget_tier: "high",
        online_order: false,
        book_table: true,
        review_highlights: "Romantic rooftop ambiance for date night.",
        quality_score: 4.47,
      }),
      makeVenue({
        id: "p4_c1",
        name: "Tea Villa Cafe",
        location: "Jayanagar",
        city_zone: "Jayanagar",
        cuisines: ["Cafe", "Italian", "Desserts"],
        rest_types: ["Cafe"],
        rating: 4.3,
        votes: 1100,
        cost_for_two: 800,
        budget_tier: "medium",
        dish_liked: ["Pasta", "Waffles", "Filter Coffee"],
        review_highlights: "Great pasta, coffee, and desserts.",
        quality_score: 4.28,
      }),
      makeVenue({
        id: "p5_j1",
        name: "Hae Kum Gang",
        location: "Brigade Road",
        city_zone: "BTM",
        cuisines: ["Japanese", "Korean"],
        rest_types: ["Casual Dining"],
        rating: 4.5,
        votes: 1211,
        cost_for_two: 1100,
        budget_tier: "medium",
        quality_score: 4.47,
      }),
    ];

    replaceCatalog(db, catalog, {
      datasetVersion: "persona-test-v1",
      rawRowCount: catalog.length,
      deduplicatedRowCount: catalog.length,
      ingestedAt: "2026-12-26T00:00:00Z",
    });
    repository = new RestaurantRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  it("handles P1-P5 and P5-B personas with strict grounding and UTF-8 rupee formatting (EC-7.1, EC-7.2, EC-7.4)", async () => {
    const config = loadConfig({ NODE_ENV: "test", LLM_API_KEY: "test-key" });
    const mockClient: LLMClient = {
      generateRecommendations: vi.fn().mockImplementation(async (input) => {
        const match = input.userPrompt.match(/<input_payload>\n([\s\S]*?)\n<\/input_payload>/);
        const payload = JSON.parse(match?.[1] ?? "{}") as {
          candidates: Array<{ id: string; name: string }>;
        };
        const first = payload.candidates[0];
        return {
          rawText: JSON.stringify({
            summary: first ? `Recommended ${first.name}.` : "No candidates.",
            recommendations: first
              ? [
                  {
                    restaurant_id: first.id,
                    rank: 1,
                    fit_tags: ["Grounded"],
                    explanation: `${first.name} matches your preferences.`,
                  },
                ]
              : [],
          }),
          model: "openai/gpt-oss-120b",
          provider: "groq",
          latencyMs: 25,
        };
      }),
    };

    const service = new RecommenderService({
      repository,
      config,
      llmClient: mockClient,
      logger: createDefaultLogger("silent"),
    });

    // P1: Budget Quick Diner
    const p1 = await service.recommend(
      RecommendationRequestSchema.parse({
        location: "Indiranagar",
        budget: "low",
        cuisines: ["South Indian"],
        preferences: "quick service, online order",
        online_order: true,
        top_k: 1,
      }),
    );
    expect(p1.status).toBe("ok");
    expect(p1.recommendations[0]?.id).toBe("p1_s1");
    expect(formatCliOutput(p1)).toContain("₹300 for two");

    // P2: Family Dinner Planner
    const p2 = await service.recommend(
      RecommendationRequestSchema.parse({
        location: "Koramangala",
        budget: "medium",
        cuisines: ["Italian"],
        min_rating: 4.0,
        preferences: "family-friendly, table booking",
        book_table: true,
        top_k: 2,
      }),
    );
    expect(p2.status).toBe("ok");
    expect(p2.recommendations.map((r) => r.id)).toContain("p2_f1");

    // P3: Date-Night / Fine Dining (city-wide high budget)
    const p3 = await service.recommend(
      RecommendationRequestSchema.parse({
        location: "Bangalore",
        budget: "high",
        min_rating: 4.3,
        book_table: true,
        preferences: "romantic ambiance",
        top_k: 1,
      }),
    );
    expect(p3.status).toBe("ok");
    expect(p3.recommendations[0]?.id).toBe("p3_d1");

    // P4: Dish & Cafe Explorer
    const p4 = await service.recommend(
      RecommendationRequestSchema.parse({
        location: "Jayanagar",
        budget: "medium",
        cuisines: ["Cafe"],
        preferences: "pasta, coffee, desserts",
        top_k: 1,
      }),
    );
    expect(p4.status).toBe("ok");
    expect(p4.recommendations[0]?.id).toBe("p4_c1");

    // P5: Out-of-City Visitor -> unsupported_location
    const p5 = await service.recommend(
      RecommendationRequestSchema.parse({
        location: "Delhi",
        budget: "medium",
        cuisines: ["North Indian"],
      }),
    );
    expect(p5.status).toBe("unsupported_location");
    expect(p5.recommendations).toEqual([]);

    // P5-B: Conflicting constraints (EC-7.1) -> relaxation ladder
    const p5b = await service.recommend(
      RecommendationRequestSchema.parse({
        location: "BTM",
        budget: "low",
        cuisines: ["Japanese"],
        min_rating: 4.8,
        top_k: 1,
      }),
    );
    expect(p5b.status).toBe("ok");
    expect(p5b.query_metadata.applied_relaxations.length).toBeGreaterThan(0);
    expect(p5b.recommendations[0]?.id).toBe("p5_j1");

    // P5-C: Broad ambiguous input (EC-7.2)
    const broad = await service.recommend(RecommendationRequestSchema.parse({ location: "" }));
    expect(broad.status).toBe("ok");
    expect(broad.recommendations.length).toBeGreaterThan(0);
  });
});
