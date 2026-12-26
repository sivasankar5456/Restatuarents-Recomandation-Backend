import { describe, expect, it } from "vitest";
import {
  cleanUrl,
  deriveBudgetTier,
  extractReviewHighlights,
  parseBoolean,
  parseCost,
  parseListField,
  parseRating,
  parseVotes,
} from "../src/etl/cleaners.js";

describe("ETL cleaners", () => {
  it("parses ratings including spaces, NEW, -, and invalid values (EC-1.1)", () => {
    expect(parseRating("4.1/5")).toEqual({ rating: 4.1, isNew: false });
    expect(parseRating(" 4.3 / 5 ")).toEqual({ rating: 4.3, isNew: false });
    expect(parseRating("NEW")).toEqual({ rating: null, isNew: true });
    expect(parseRating("new")).toEqual({ rating: null, isNew: true });
    expect(parseRating("-")).toEqual({ rating: null, isNew: false });
    expect(parseRating("")).toEqual({ rating: null, isNew: false });
    expect(parseRating(null)).toEqual({ rating: null, isNew: false });
    expect(parseRating("6.2/5")).toEqual({ rating: null, isNew: false });
  });

  it("parses comma-formatted costs and derives budget tiers (EC-1.2)", () => {
    expect(parseCost("1,200")).toBe(1200);
    expect(parseCost("350")).toBe(350);
    expect(parseCost("0")).toBeNull();
    expect(parseCost("")).toBeNull();
    expect(parseCost(null)).toBeNull();

    expect(deriveBudgetTier(350)).toBe("low");
    expect(deriveBudgetTier(500)).toBe("low");
    expect(deriveBudgetTier(501)).toBe("medium");
    expect(deriveBudgetTier(1200)).toBe("medium");
    expect(deriveBudgetTier(1500)).toBe("high");
    expect(deriveBudgetTier(null)).toBeNull();
  });

  it("splits and deduplicates multi-value list fields case-insensitively (EC-1.3)", () => {
    expect(parseListField("North Indian, north indian, , Chinese, ")).toEqual([
      "North Indian",
      "Chinese",
    ]);
    expect(parseListField("nan")).toEqual([]);
    expect(parseListField(null)).toEqual([]);
  });

  it("parses votes and booleans safely", () => {
    expect(parseVotes("1,450")).toBe(1450);
    expect(parseVotes("")).toBe(0);
    expect(parseVotes("-5")).toBe(0);

    expect(parseBoolean("Yes")).toBe(true);
    expect(parseBoolean("No")).toBe(false);
    expect(parseBoolean(undefined)).toBe(false);
  });

  it("extracts and caps review highlights from stringified tuple lists without eval (EC-1.4)", () => {
    const raw =
      "[('Rated 4.0', 'RATED\\n  Great pasta and quick service!'), ('Rated 5.0', 'RATED\\n  Loved the wood fired pizza and cozy seating.'), ('Rated 4.0', 'RATED\\n  Great pasta and quick service!')]";
    const result = extractReviewHighlights(raw, 120);

    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThanOrEqual(120);
    expect(result).toContain("Great pasta and quick service!");
    expect(result).not.toContain("RATED");
    expect(extractReviewHighlights("[]")).toBeNull();
  });

  it("strips tracking query parameters from Zomato URLs", () => {
    expect(cleanUrl("https://www.zomato.com/bangalore/jalsa?context=abc")).toBe(
      "https://www.zomato.com/bangalore/jalsa",
    );
    expect(cleanUrl("not-a-url")).toBeNull();
  });
});
