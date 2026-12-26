import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { buildSafeFtsQuery, RestaurantRepository } from "../src/db/repository.js";
import { initializeSchema, openDatabase, replaceCatalog } from "../src/db/schema.js";
import { RecommendationRequestSchema, type RestaurantRecord } from "../src/models/schemas.js";

function makeRecord(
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
    votes: 500,
    cost_for_two: 900,
    budget_tier: "medium",
    online_order: true,
    book_table: true,
    dish_liked: ["Pasta", "Pizza"],
    review_highlights: "Great wood fired pizza and family friendly seating.",
    quality_score: 4.25,
    ...overrides,
  };
}

describe("RestaurantRepository", () => {
  let db: Database.Database;
  let repo: RestaurantRepository;

  beforeEach(() => {
    db = openDatabase(":memory:", { wal: false });
    initializeSchema(db);

    const fixture: RestaurantRecord[] = [
      makeRecord({
        id: "r1",
        name: "Bistro Claytopia",
        location: "Koramangala 1st Block",
        city_zone: "BTM",
        rating: 4.4,
        votes: 1200,
        cost_for_two: 1000,
        budget_tier: "medium",
        quality_score: 4.38,
      }),
      makeRecord({
        id: "r2",
        name: "Truffles",
        location: "Koramangala 5th Block",
        city_zone: "BTM",
        cuisines: ["American", "Cafe"],
        rating: 4.7,
        votes: 14000,
        cost_for_two: 900,
        budget_tier: "medium",
        book_table: false,
        quality_score: 4.69,
      }),
      makeRecord({
        id: "r3",
        name: "Roma Express",
        location: "Koramangala 4th Block",
        city_zone: "BTM",
        cuisines: ["Italian"],
        rating: 3.8,
        votes: 350,
        cost_for_two: 450,
        budget_tier: "low",
        quality_score: 3.8,
      }),
      makeRecord({
        id: "r4",
        name: "BTM Trattoria",
        location: "BTM",
        city_zone: "BTM",
        cuisines: ["Italian"],
        rating: 4.2,
        votes: 800,
        cost_for_two: 850,
        budget_tier: "medium",
        quality_score: 4.18,
      }),
      makeRecord({
        id: "r5",
        name: "Indiranagar Dosa",
        location: "Indiranagar",
        city_zone: "Indiranagar",
        cuisines: ["South Indian"],
        rest_types: ["Quick Bites"],
        rating: 4.3,
        votes: 2400,
        cost_for_two: 300,
        budget_tier: "low",
        book_table: false,
        dish_liked: ["Masala Dosa"],
        review_highlights: "Quick service and crisp dosas.",
        quality_score: 4.29,
      }),
      makeRecord({
        id: "r6",
        name: "New Tiny Spot",
        location: "Indiranagar",
        city_zone: "Indiranagar",
        cuisines: ["South Indian"],
        rating: null,
        is_new: true,
        votes: 0,
        cost_for_two: 250,
        budget_tier: "low",
        quality_score: 0,
      }),
    ];

    replaceCatalog(db, fixture, {
      datasetVersion: "test-v1",
      rawRowCount: 6,
      deduplicatedRowCount: 6,
      ingestedAt: "2026-12-11T00:00:00Z",
    });

    repo = new RestaurantRepository(db);
  });

  afterEach(() => {
    db.close();
  });

  it("returns sorted metadata for locations, city_zones, cuisines, and budget_tiers", () => {
    const meta = repo.getMetadata();
    expect(meta.locations.map((l) => l.name)).toEqual([
      "BTM",
      "Indiranagar",
      "Koramangala 1st Block",
      "Koramangala 4th Block",
      "Koramangala 5th Block",
    ]);
    expect(meta.city_zones).toEqual(["BTM", "Indiranagar"]);
    expect(meta.cuisines).toEqual(["American", "Cafe", "Italian", "South Indian"]);
    expect(meta.budget_tiers).toEqual({
      low: { max: 500 },
      medium: { min: 501, max: 1200 },
      high: { min: 1201 },
    });
  });

  it("returns unsupported_location for out-of-dataset cities like Delhi (EC-2.1)", () => {
    const req = RecommendationRequestSchema.parse({ location: "Delhi", cuisines: ["Italian"] });
    const res = repo.findCandidates(req);

    expect(res.status).toBe("unsupported_location");
    expect(res.candidates).toEqual([]);
    if (res.locationResolution.kind === "unsupported") {
      expect(res.locationResolution.supportedLocations.length).toBeGreaterThan(0);
    }
  });

  it("supports city-wide aliases and parent neighborhood prefix matching (EC-2.2)", () => {
    const cityWide = repo.findCandidates(
      RecommendationRequestSchema.parse({ location: "Bengaluru" }),
    );
    expect(cityWide.status).toBe("ok");
    expect(cityWide.locationResolution.kind).toBe("city_wide");
    expect(cityWide.candidates).toHaveLength(6);

    const koramangalaStrict = repo.findCandidates(
      RecommendationRequestSchema.parse({ location: "koramangala" }),
      3,
    );
    expect(koramangalaStrict.status).toBe("ok");
    expect(koramangalaStrict.candidates.map((c) => c.id).sort()).toEqual(["r1", "r2", "r3"]);
    expect(koramangalaStrict.appliedRelaxations).toEqual([]);

    // With default MIN_CANDIDATES=5, 3 < 5 expands to city_zone ("BTM") and includes r4
    const koramangalaRelaxed = repo.findCandidates(
      RecommendationRequestSchema.parse({ location: "koramangala" }),
    );
    expect(koramangalaRelaxed.candidates.map((c) => c.id).sort()).toEqual(["r1", "r2", "r3", "r4"]);
    expect(koramangalaRelaxed.appliedRelaxations).toHaveLength(1);
  });

  it("applies the relaxation ladder in order when strict matches < MIN_CANDIDATES (EC-2.3)", () => {
    const req = RecommendationRequestSchema.parse({
      location: "Koramangala 4th Block",
      budget: "low",
      cuisines: ["Italian"],
      min_rating: 4.1,
    });

    // Strict (Koramangala 4th Block, low, Italian, >=4.1) has 0 matches (r3 is 3.8).
    // Level 1 (min_rating 4.1 -> 3.8) finds r3 (1 match < 3).
    // Level 2 (low -> medium) stays 1 match in Koramangala 4th Block.
    // Level 3 (expand to city_zone BTM) finds r1, r3, r4 (3 matches).
    const res = repo.findCandidates(req, 3);
    expect(res.status).toBe("ok");
    expect(res.candidates.map((c) => c.id).sort()).toEqual(["r1", "r3", "r4"]);
    expect(res.appliedRelaxations).toHaveLength(3);
    expect(res.appliedRelaxations[0]).toContain("Relaxed minimum rating");
    expect(res.appliedRelaxations[1]).toContain("Expanded budget");
    expect(res.appliedRelaxations[2]).toContain("Expanded area");
  });

  it("excludes unrated NEW venues when min_rating > 0 and includes them when min_rating = 0 (EC-2.5)", () => {
    const ratedOnly = repo.findCandidates(
      RecommendationRequestSchema.parse({ location: "Indiranagar", min_rating: 4.0 }),
      1,
    );
    expect(ratedOnly.candidates.map((c) => c.id)).toEqual(["r5"]);

    const allowNew = repo.findCandidates(
      RecommendationRequestSchema.parse({ location: "Indiranagar", min_rating: 0 }),
      1,
    );
    expect(allowNew.candidates.map((c) => c.id)).toEqual(["r5", "r6"]);
  });

  it("sanitizes special FTS5 operators and characters safely without SQL errors (EC-2.6)", () => {
    const safeQuery = buildSafeFtsQuery('café & grill (fast) - "best" OR quick * NOT');
    expect(safeQuery).not.toBeNull();
    expect(() =>
      repo.searchFtsMatches('café & grill (fast) - "best" OR quick * NOT'),
    ).not.toThrow();

    const hits = repo.searchFtsMatches('quick (service) "dosa"');
    expect(hits.has("r5")).toBe(true);
  });

  it("does not fabricate relaxation notices when relaxation adds zero extra matches (EC-2.7)", () => {
    const res = repo.findCandidates(
      RecommendationRequestSchema.parse({
        location: "Indiranagar",
        cuisines: ["South Indian"],
        min_rating: 4.0,
      }),
      5,
    );
    // Only r5 matches >= 4.0; r6 is NULL so Level 1..3 add 0 new matches
    expect(res.candidates).toHaveLength(1);
    expect(res.appliedRelaxations).toEqual([]);
  });

  it("looks up canonical records by IDs via getByIds", () => {
    const map = repo.getByIds(["r1", "r5", "missing"]);
    expect(map.size).toBe(2);
    expect(map.get("r1")?.name).toBe("Bistro Claytopia");
    expect(map.get("r5")?.name).toBe("Indiranagar Dosa");
  });
});
