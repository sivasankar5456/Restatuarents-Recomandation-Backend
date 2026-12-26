import { describe, expect, it } from "vitest";
import { preScoreCandidates } from "../src/engine/preScorer.js";
import { computeBayesianQualityScore } from "../src/etl/deduplicator.js";
import { RecommendationRequestSchema, type RestaurantRecord } from "../src/models/schemas.js";

function makeCandidate(
  overrides: Partial<RestaurantRecord> & { id: string; name: string },
): RestaurantRecord {
  return {
    location: "Koramangala 5th Block",
    city_zone: "BTM",
    address: "100 Feet Road",
    url: null,
    phone: null,
    cuisines: ["Italian"],
    rest_types: ["Casual Dining"],
    listed_types: ["Dine-out"],
    rating: 4.2,
    is_new: false,
    votes: 500,
    cost_for_two: 900,
    budget_tier: "medium",
    online_order: true,
    book_table: false,
    dish_liked: [],
    review_highlights: null,
    quality_score: 4.18,
    ...overrides,
  };
}

describe("preScoreCandidates", () => {
  it("ranks proven high-vote venues above tiny-vote 4.9 outliers via Bayesian quality_score (EC-2.4)", () => {
    const tinyOutlier = makeCandidate({
      id: "tiny",
      name: "Tiny Outlier",
      rating: 4.9,
      votes: 3,
      quality_score: computeBayesianQualityScore(4.9, 3, 3.9),
    });
    const provenFavorite = makeCandidate({
      id: "proven",
      name: "Proven Favorite",
      rating: 4.5,
      votes: 2400,
      quality_score: computeBayesianQualityScore(4.5, 2400, 3.9),
    });

    const req = RecommendationRequestSchema.parse({ location: "Koramangala" });
    const ranked = preScoreCandidates([tinyOutlier, provenFavorite], req, new Map());

    expect(ranked.map((r) => r.record.id)).toEqual(["proven", "tiny"]);
  });

  it("prioritizes exact multi-cuisine matches and FTS5/qualitative preference signals", () => {
    const singleCuisine = makeCandidate({
      id: "single",
      name: "Single Match",
      cuisines: ["Cafe"],
      rest_types: ["Cafe"],
      quality_score: 4.3,
    });
    const multiAndFts = makeCandidate({
      id: "multi",
      name: "Family Bistro",
      cuisines: ["Italian", "Cafe"],
      rest_types: ["Casual Dining"],
      book_table: true,
      dish_liked: ["Wood Fired Pizza"],
      review_highlights: "Great family-friendly place with pasta.",
      quality_score: 4.25,
    });

    const req = RecommendationRequestSchema.parse({
      cuisines: ["Italian", "Cafe"],
      preferences: "family-friendly pasta",
    });
    const ftsScores = new Map<string, number>([["multi", 3.5]]);

    const ranked = preScoreCandidates([singleCuisine, multiAndFts], req, ftsScores);
    expect(ranked[0]?.record.id).toBe("multi");
    expect(ranked[0]?.matchedCuisines).toBe(2);
  });

  it("caps output at TOP_M_FOR_LLM (12) without padding fewer results (EC-2.7)", () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      makeCandidate({
        id: `rest_${i}`,
        name: `Restaurant ${i}`,
        quality_score: 4.0 + i * 0.01,
      }),
    );

    const req = RecommendationRequestSchema.parse({});
    const capped = preScoreCandidates(many, req, new Map());
    expect(capped).toHaveLength(12);

    const few = many.slice(0, 2);
    const notPadded = preScoreCandidates(few, req, new Map());
    expect(notPadded).toHaveLength(2);
  });
});
