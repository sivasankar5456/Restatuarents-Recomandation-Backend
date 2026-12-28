/**
 * Pipeline Step 3 (Pre-Scorer) — Score filtered DB candidates & pick Top 12 for the Groq prompt.
 */
import { PIPELINE_CONSTANTS } from "../config.js";
import type { RecommendationRequest, RestaurantRecord } from "../models/schemas.js";

export interface ScoredCandidate {
  record: RestaurantRecord;
  score: number;
  matchedCuisines: number;
  ftsScore: number;
}

interface PreferenceSignalRule {
  keywords: readonly string[];
  restTypes: readonly string[];
  listedTypes: readonly string[];
  requiresBookTable?: boolean;
  requiresOnlineOrder?: boolean;
}

const PREFERENCE_SIGNAL_RULES: readonly PreferenceSignalRule[] = [
  {
    keywords: ["family", "kids", "group", "dinner"],
    restTypes: ["casual dining", "buffet"],
    listedTypes: ["dine-out", "buffet"],
    requiresBookTable: true,
  },
  {
    keywords: ["quick", "fast", "express", "takeaway", "lunch"],
    restTypes: ["quick bites", "cafe", "takeaway", "delivery"],
    listedTypes: ["delivery", "cafes"],
    requiresOnlineOrder: true,
  },
  {
    keywords: ["romantic", "date", "ambiance", "ambience", "rooftop"],
    restTypes: ["fine dining", "lounge", "microbrewery", "casual dining"],
    listedTypes: ["dine-out", "drinks & nightlife"],
    requiresBookTable: true,
  },
];

/** [1] Score exact (1.0) vs. partial (0.7) cuisine matches against the restaurant's cuisines. */
function computeCuisineMatchScore(
  venueCuisines: readonly string[],
  requestedCuisines: readonly string[],
): { matchedCount: number; weightedMatch: number } {
  if (requestedCuisines.length === 0) return { matchedCount: 0, weightedMatch: 0 };

  const lowerVenue = venueCuisines.map((c) => c.toLowerCase());
  let matchedCount = 0;
  let weightedMatch = 0;

  for (const req of requestedCuisines) {
    const target = req.toLowerCase();
    if (lowerVenue.some((c) => c === target)) {
      matchedCount += 1;
      weightedMatch += 1.0;
    } else if (lowerVenue.some((c) => c.includes(target))) {
      matchedCount += 1;
      weightedMatch += 0.7;
    }
  }
  return { matchedCount, weightedMatch };
}

/** [2] Boost venues matching qualitative cues (family, quick, romantic) and dish/review tokens. */
function computeQualitativeBoost(record: RestaurantRecord, rawPreferences: string): number {
  const prefsLower = rawPreferences.trim().toLowerCase();
  if (!prefsLower) return 0;

  let boost = 0;
  const venueTypes = [
    ...record.rest_types.map((t) => t.toLowerCase()),
    ...record.listed_types.map((t) => t.toLowerCase()),
  ];

  for (const rule of PREFERENCE_SIGNAL_RULES) {
    if (!rule.keywords.some((kw) => prefsLower.includes(kw))) continue;

    if (venueTypes.some((vt) => rule.restTypes.includes(vt) || rule.listedTypes.includes(vt))) {
      boost += 0.45;
    }
    if (rule.requiresBookTable && record.book_table) {
      boost += 0.25;
    }
    if (rule.requiresOnlineOrder && record.online_order) {
      boost += 0.25;
    }
  }

  // Direct token overlap against dish_liked and review_highlights
  const tokens = (prefsLower.match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 8);
  const dishText = record.dish_liked.join(" ").toLowerCase();
  const reviewText = (record.review_highlights ?? "").toLowerCase();

  for (const token of tokens) {
    if (dishText.includes(token)) boost += 0.35;
    if (reviewText.includes(token)) boost += 0.2;
  }

  return Math.min(boost, 2.0);
}

/**
 * [3] Deterministically ranks filtered candidates and selects the top M (configured as 12)
 * for prompt context injection, balancing Bayesian rating, cuisine match, and FTS5 hits.
 */
export function preScoreCandidates(
  candidates: readonly RestaurantRecord[],
  request: RecommendationRequest,
  ftsScores: ReadonlyMap<string, number>,
  limit: number = PIPELINE_CONSTANTS.TOP_M_FOR_LLM,
): ScoredCandidate[] {
  if (candidates.length === 0 || limit <= 0) return [];

  const scored: ScoredCandidate[] = candidates.map((record) => {
    const { matchedCount: matchedCuisines, weightedMatch } = computeCuisineMatchScore(
      record.cuisines,
      request.cuisines,
    );
    const cuisineRatio = request.cuisines.length > 0 ? weightedMatch / request.cuisines.length : 0;
    const allCuisinesBonus =
      request.cuisines.length > 1 && matchedCuisines === request.cuisines.length ? 0.5 : 0;

    const rawFts = ftsScores.get(record.id) ?? 0;
    const ftsBoost = rawFts > 0 ? Math.min(1.5, 0.5 + rawFts * 0.15) : 0;
    const qualitativeBoost = computeQualitativeBoost(record, request.preferences);

    let serviceBoost = 0;
    if (request.online_order === true && record.online_order) serviceBoost += 0.2;
    if (request.book_table === true && record.book_table) serviceBoost += 0.2;

    const score =
      record.quality_score +
      cuisineRatio * 2.0 +
      allCuisinesBonus +
      ftsBoost +
      qualitativeBoost +
      serviceBoost;

    return {
      record,
      score: Math.round(score * 1000) / 1000,
      matchedCuisines,
      ftsScore: rawFts,
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.record.quality_score !== a.record.quality_score) {
      return b.record.quality_score - a.record.quality_score;
    }
    return b.record.votes - a.record.votes;
  });

  return scored.slice(0, limit);
}
