/**
 * ETL Step 3 — Merge ~51.7k duplicate Zomato rows into ~12.5k unique venues + Bayesian score.
 */
import crypto from "node:crypto";
import { PIPELINE_CONSTANTS } from "../config.js";
import type { RestaurantRecord } from "../models/schemas.js";
import {
  capSnippets,
  cleanUrl,
  deriveBudgetTier,
  extractReviewHighlights,
  normalizeKeyPart,
  normalizeText,
  parseBoolean,
  parseCost,
  parseListField,
  parseRating,
  parseVotes,
} from "./cleaners.js";

export interface RawZomatoRow {
  url?: string;
  address?: string;
  name?: string;
  online_order?: string;
  book_table?: string;
  rate?: string;
  votes?: string;
  phone?: string;
  location?: string;
  rest_type?: string;
  dish_liked?: string;
  cuisines?: string;
  "approx_cost(for two people)"?: string;
  reviews_list?: string;
  menu_item?: string;
  "listed_in(type)"?: string;
  "listed_in(city)"?: string;
}

interface RestaurantAccumulator {
  id: string;
  name: string;
  location: string;
  cityZone: string | null;
  address: string | null;
  url: string | null;
  phone: string | null;
  cuisines: string[];
  cuisineKeys: Set<string>;
  restTypes: string[];
  restTypeKeys: Set<string>;
  listedTypes: string[];
  listedTypeKeys: Set<string>;
  dishLiked: string[];
  dishKeys: Set<string>;
  ratings: number[];
  isNew: boolean;
  votes: number;
  costs: number[];
  onlineOrder: boolean;
  bookTable: boolean;
  reviewSnippets: string[];
  reviewKeys: Set<string>;
}

/**
 * [1] Generates a deterministic canonical ID for a restaurant branch.
 * Distinct addresses/locations remain separate so multi-branch chains never collide.
 */
export function buildCanonicalRestaurantId(
  name: string,
  address: string | null,
  location: string,
): string {
  const normName = normalizeKeyPart(name);
  const normAddr = normalizeKeyPart(address);
  const normLoc = normalizeKeyPart(location);
  const locationPart = normAddr || normLoc;
  const hash = crypto.createHash("sha256").update(`${normName}|${locationPart}`).digest("hex");
  return `rest_${hash.slice(0, 16)}`;
}

/** [2] Merge unique string values (cuisines, dishes, types) case-insensitively. */
function addUniqueValues(target: string[], seen: Set<string>, values: readonly string[]): void {
  for (const val of values) {
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    target.push(val);
  }
}

/** [3] Compute median cost across duplicate listings for the same venue. */
function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? null;
  }
  const left = sorted[mid - 1] ?? 0;
  const right = sorted[mid] ?? 0;
  return Math.round((left + right) / 2);
}

/**
 * [4] Computes Bayesian smoothed quality score: (v / (v + m)) * R + (m / (v + m)) * C.
 * Unrated venues receive 0 so tiny/unrated entries do not outrank proven ones.
 */
export function computeBayesianQualityScore(
  rating: number | null,
  votes: number,
  datasetMeanRating: number,
  smoothingM: number = PIPELINE_CONSTANTS.BAYESIAN_SMOOTHING_M,
): number {
  if (rating === null) return 0;
  const score =
    (votes / (votes + smoothingM)) * rating +
    (smoothingM / (votes + smoothingM)) * datasetMeanRating;
  return Math.round(score * 1000) / 1000;
}

/**
 * [5] Cleans and deduplicates raw Zomato CSV rows into canonical RestaurantRecord entries.
 */
export function deduplicateRestaurants(rows: Iterable<RawZomatoRow>): {
  records: RestaurantRecord[];
  rawCount: number;
} {
  const grouped = new Map<string, RestaurantAccumulator>();
  let rawCount = 0;

  for (const row of rows) {
    rawCount += 1;

    const name = normalizeText(row.name);
    if (!name) continue;

    const cityZone = normalizeText(row["listed_in(city)"]) || null;
    const location = normalizeText(row.location) || cityZone || "Bangalore";
    const address = normalizeText(row.address) || null;
    const id = buildCanonicalRestaurantId(name, address, location);

    const parsedRating = parseRating(row.rate);
    const votes = parseVotes(row.votes);
    const cost = parseCost(row["approx_cost(for two people)"]);
    const cuisines = parseListField(row.cuisines);
    const restTypes = parseListField(row.rest_type);
    const listedTypes = parseListField(row["listed_in(type)"]);
    const dishLiked = parseListField(row.dish_liked);
    const onlineOrder = parseBoolean(row.online_order);
    const bookTable = parseBoolean(row.book_table);
    const reviewHighlight = extractReviewHighlights(row.reviews_list);
    const url = cleanUrl(row.url);
    const phone = normalizeText(row.phone) || null;

    let acc = grouped.get(id);
    if (!acc) {
      acc = {
        id,
        name,
        location,
        cityZone,
        address,
        url,
        phone,
        cuisines: [],
        cuisineKeys: new Set<string>(),
        restTypes: [],
        restTypeKeys: new Set<string>(),
        listedTypes: [],
        listedTypeKeys: new Set<string>(),
        dishLiked: [],
        dishKeys: new Set<string>(),
        ratings: [],
        isNew: false,
        votes: 0,
        costs: [],
        onlineOrder: false,
        bookTable: false,
        reviewSnippets: [],
        reviewKeys: new Set<string>(),
      };
      grouped.set(id, acc);
    }

    if (!acc.address && address) acc.address = address;
    if (!acc.cityZone && cityZone) acc.cityZone = cityZone;
    if (!acc.url && url) acc.url = url;
    if (!acc.phone && phone) acc.phone = phone;

    if (parsedRating.rating !== null) {
      acc.ratings.push(parsedRating.rating);
    } else if (parsedRating.isNew) {
      acc.isNew = true;
    }

    acc.votes = Math.max(acc.votes, votes);
    if (cost !== null) acc.costs.push(cost);
    acc.onlineOrder = acc.onlineOrder || onlineOrder;
    acc.bookTable = acc.bookTable || bookTable;

    addUniqueValues(acc.cuisines, acc.cuisineKeys, cuisines);
    addUniqueValues(acc.restTypes, acc.restTypeKeys, restTypes);
    addUniqueValues(acc.listedTypes, acc.listedTypeKeys, listedTypes);
    addUniqueValues(acc.dishLiked, acc.dishKeys, dishLiked);

    if (reviewHighlight) {
      for (const snippet of reviewHighlight.split(" | ")) {
        const key = snippet.toLowerCase().slice(0, 80);
        if (!acc.reviewKeys.has(key)) {
          acc.reviewKeys.add(key);
          acc.reviewSnippets.push(snippet);
        }
      }
    }
  }

  // First pass: compute dataset mean rating across deduplicated rated restaurants
  const intermediate = Array.from(grouped.values()).map((acc) => {
    const rating = acc.ratings.length > 0 ? Math.max(...acc.ratings) : null;
    const costForTwo = computeMedian(acc.costs);
    return {
      acc,
      rating,
      isNew: rating === null && acc.isNew,
      costForTwo,
      budgetTier: deriveBudgetTier(costForTwo),
    };
  });

  const ratedValues = intermediate
    .map((item) => item.rating)
    .filter((rating): rating is number => rating !== null);

  const meanRating =
    ratedValues.length > 0
      ? ratedValues.reduce((sum, value) => sum + value, 0) / ratedValues.length
      : 3.5;

  const records: RestaurantRecord[] = intermediate.map((item) => ({
    id: item.acc.id,
    name: item.acc.name,
    location: item.acc.location,
    city_zone: item.acc.cityZone,
    address: item.acc.address,
    url: item.acc.url,
    phone: item.acc.phone,
    cuisines: item.acc.cuisines,
    rest_types: item.acc.restTypes,
    listed_types: item.acc.listedTypes,
    rating: item.rating,
    is_new: item.isNew,
    votes: item.acc.votes,
    cost_for_two: item.costForTwo,
    budget_tier: item.budgetTier,
    online_order: item.acc.onlineOrder,
    book_table: item.acc.bookTable,
    dish_liked: item.acc.dishLiked,
    review_highlights: capSnippets(
      item.acc.reviewSnippets,
      PIPELINE_CONSTANTS.MAX_REVIEW_HIGHLIGHTS_CHARS,
    ),
    quality_score: computeBayesianQualityScore(item.rating, item.acc.votes, meanRating),
  }));

  return { records, rawCount };
}
