import { describe, expect, it } from "vitest";
import path from "node:path";
import { loadConfig, resolveBackendPath } from "../src/config.js";
import { TARGET_PERSONAS } from "../src/models/personas.js";
import {
  LLMRecommendationResponseSchema,
  RecommendationRequestSchema,
  RestaurantRecordSchema,
} from "../src/models/schemas.js";

describe("loadConfig", () => {
  it("loads defaults and warns gracefully when LLM_API_KEY is missing or placeholder (EC-0.1)", () => {
    const warnings: string[] = [];
    const config = loadConfig(
      { NODE_ENV: "development", LLM_API_KEY: "your_api_key_here" },
      { warn: (msg) => warnings.push(msg) },
    );

    expect(config.port).toBe(3000);
    expect(config.llmConfigured).toBe(false);
    expect(config.llmApiKey).toBe("");
    expect(config.budgetThresholds).toEqual({
      lowMax: 500,
      mediumMin: 501,
      mediumMax: 1200,
      highMin: 1201,
    });
    expect(warnings).toHaveLength(1);
  });

  it("marks llmConfigured true when only LLM_API_KEY is supplied and supports GROQ_BASE_URL/GROQ_MODEL", () => {
    const config = loadConfig({ LLM_API_KEY: "test-secret-key" });
    expect(config.llmConfigured).toBe(true);
    expect(config.llmApiKey).toBe("test-secret-key");
    expect(config.llmProvider).toBe("groq");
    expect(config.llmModel).toBe("openai/gpt-oss-120b");
    expect(config.groqBaseUrl).toBe("https://api.groq.com");
    expect(config.llmTimeoutMs).toBe(8000);

    const customGroq = loadConfig({
      NODE_ENV: "test",
      LLM_API_KEY: "test-secret-key",
      GROQ_BASE_URL: "https://custom.groq.example.com",
      GROQ_MODEL: "openai/gpt-oss-20b",
    });
    expect(customGroq.groqBaseUrl).toBe("https://custom.groq.example.com");
    expect(customGroq.llmModel).toBe("openai/gpt-oss-20b");
  });

  it("resolves default DB_PATH relative to backend root", () => {
    const config = loadConfig({ NODE_ENV: "test" });
    expect(config.dbPath).toBe("./data/restaurants.db");
    expect(resolveBackendPath(config.dbPath)).toBe(
      path.resolve(import.meta.dirname, "..", "data", "restaurants.db"),
    );
  });
});

describe("RecommendationRequestSchema", () => {
  it("applies defaults and trims whitespace / empty cuisine tokens (EC-0.4)", () => {
    const parsed = RecommendationRequestSchema.parse({
      location: "   Koramangala   ",
      cuisines: ["", "  Italian ", "   ", "Cafe"],
      preferences: "  family-friendly   ",
    });

    expect(parsed).toEqual({
      location: "Koramangala",
      budget: "any",
      cuisines: ["Italian", "Cafe"],
      min_rating: 0,
      preferences: "family-friendly",
      online_order: null,
      book_table: null,
      top_k: 5,
    });
  });

  it("rejects out-of-bounds top_k and min_rating (EC-0.2)", () => {
    expect(() => RecommendationRequestSchema.parse({ top_k: 0 })).toThrow();
    expect(() => RecommendationRequestSchema.parse({ top_k: 100 })).toThrow();
    expect(() => RecommendationRequestSchema.parse({ min_rating: -1 })).toThrow();
    expect(() => RecommendationRequestSchema.parse({ min_rating: 6.5 })).toThrow();
  });

  it("rejects oversized preferences strings > 500 chars (EC-0.3)", () => {
    const tooLong = "a".repeat(501);
    expect(() => RecommendationRequestSchema.parse({ preferences: tooLong })).toThrow();
  });
});

describe("Domain & LLM schemas", () => {
  it("validates a canonical RestaurantRecord", () => {
    const record = RestaurantRecordSchema.parse({
      id: "rest_123",
      name: "Truffles",
      location: "Koramangala 5th Block",
      city_zone: "Koramangala 5th Block",
      address: "93/A, Koramangala",
      url: "https://www.zomato.com/bangalore/truffles",
      phone: "+91 80 1234 5678",
      cuisines: ["American", "Burger", "Cafe"],
      rest_types: ["Cafe", "Casual Dining"],
      listed_types: ["Dine-out", "Delivery"],
      rating: 4.7,
      is_new: false,
      votes: 14672,
      cost_for_two: 900,
      budget_tier: "medium",
      online_order: true,
      book_table: false,
      dish_liked: ["Burgers"],
      review_highlights: "Great burgers and quick service.",
      quality_score: 4.69,
    });

    expect(record.id).toBe("rest_123");
  });

  it("validates structured LLM response JSON", () => {
    const llmOutput = LLMRecommendationResponseSchema.parse({
      summary: "Top Italian spots in Koramangala.",
      recommendations: [
        {
          restaurant_id: "rest_123",
          rank: 1,
          fit_tags: ["High Rating", "Family-Friendly"],
          explanation: "Matches medium budget and strong rating.",
        },
      ],
    });

    expect(llmOutput.recommendations).toHaveLength(1);
  });

  it("defines all five target personas (P1-P5)", () => {
    expect(TARGET_PERSONAS.map((p) => p.id)).toEqual(["P1", "P2", "P3", "P4", "P5"]);
    for (const persona of TARGET_PERSONAS) {
      expect(() => RecommendationRequestSchema.parse(persona.sampleQuery)).not.toThrow();
    }
  });
});
