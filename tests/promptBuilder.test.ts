import { describe, expect, it } from "vitest";
import {
  buildRecommendationPrompt,
  estimatePromptTokens,
  serializeCandidateForPrompt,
} from "../src/engine/promptBuilder.js";
import { RecommendationRequestSchema, type RestaurantRecord } from "../src/models/schemas.js";

function makeRecord(index: number): RestaurantRecord {
  return {
    id: `rest_${index}`,
    name: `Restaurant ${index}`,
    location: "Koramangala 5th Block",
    city_zone: "BTM",
    address: `${index} 100 Feet Road`,
    url: `https://www.zomato.com/bangalore/rest-${index}`,
    phone: "0801234567",
    cuisines: ["Italian", "Cafe", "Continental", "Desserts", "Pizza", "Pasta", "Extra"],
    rest_types: ["Casual Dining", "Cafe"],
    listed_types: ["Dine-out", "Delivery"],
    rating: 4.5,
    is_new: false,
    votes: 1200 + index,
    cost_for_two: 900,
    budget_tier: "medium",
    online_order: true,
    book_table: true,
    dish_liked: ["Pasta", "Tiramisu", "Pizza", "Lasagna", "Coffee", "ExtraDish"],
    review_highlights: "A".repeat(340),
    quality_score: 4.45,
  };
}

describe("promptBuilder", () => {
  it("serializes compact candidates and enforces token budget (< 2500 candidate tokens for M=12)", () => {
    const candidates = Array.from({ length: 12 }, (_, i) => makeRecord(i + 1));
    const request = RecommendationRequestSchema.parse({
      location: "Koramangala",
      budget: "medium",
      cuisines: ["Italian", "Cafe"],
      min_rating: 4.0,
      preferences: "family-friendly, quick service",
      top_k: 5,
    });

    const single = serializeCandidateForPrompt(candidates[0]!);
    expect(single.cuisines).toHaveLength(6);
    expect(single.dish_liked).toHaveLength(5);
    expect(single.review_highlights!.length).toBeLessThanOrEqual(140);

    const built = buildRecommendationPrompt({
      request,
      candidates,
      appliedRelaxations: ["Relaxed minimum rating from 4.3 to 4.0"],
    });

    expect(built.candidateCount).toBe(12);
    expect(built.estimatedCandidateTokens).toBeLessThan(2500);
    expect(built.systemPrompt).toContain("Recommend ONLY restaurants present");
    expect(built.userPrompt).toContain("<input_payload>");
    expect(built.userPrompt).toContain("Relaxed minimum rating from 4.3 to 4.0");
    expect(estimatePromptTokens(built.userPrompt)).toBeLessThan(4000);
  });
});
