/**
 * Pipeline Step 6 (Grounding) — Validate Groq IDs, hydrate real SQLite facts, and handle fallback.
 */
import {
  LLMRecommendationResponseSchema,
  type RecommendationItem,
  type RecommendationRequest,
  type RestaurantRecord,
} from "../models/schemas.js";

export interface GroundingInput {
  rawLlmText: string | null;
  candidates: readonly RestaurantRecord[];
  request: RecommendationRequest;
  appliedRelaxations: readonly string[];
  lookupCanonical?: (ids: readonly string[]) => Map<string, RestaurantRecord>;
}

export interface GroundingResult {
  summary: string;
  recommendations: RecommendationItem[];
  fallbackUsed: boolean;
  rejectedIds: string[];
  parseError?: string;
}

/**
 * [1] Removes optional markdown code fences (```json ... ```) around JSON text.
 */
export function stripMarkdownJsonFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced && fenced[1] ? fenced[1].trim() : trimmed;
}

/**
 * [2] Generates grounded tags from canonical restaurant attributes for deterministic fallback items.
 */
export function buildFallbackFitTags(
  record: RestaurantRecord,
  request: RecommendationRequest,
): string[] {
  const tags: string[] = [];

  if (record.rating !== null && record.rating >= 4.2) {
    tags.push("Top Rated");
  } else if (record.is_new) {
    tags.push("New Listing");
  }

  if (request.budget !== "any" && record.budget_tier === request.budget) {
    tags.push("Matches Budget");
  }
  if (record.online_order) tags.push("Online Order");
  if (record.book_table) tags.push("Table Booking");

  if (tags.length === 0 && record.rest_types[0]) {
    tags.push(record.rest_types[0]);
  }
  return tags.slice(0, 4);
}

/**
 * [3] Generates a factual template explanation using only canonical DB fields.
 */
export function buildDeterministicExplanation(
  record: RestaurantRecord,
  request: RecommendationRequest,
): string {
  const cuisinesText =
    record.cuisines.length > 0 ? record.cuisines.slice(0, 3).join(", ") : "diverse cuisines";
  const ratingText =
    record.rating !== null
      ? `rated ${record.rating}/5 (${record.votes.toLocaleString("en-US")} votes)`
      : record.is_new
        ? "listed as NEW"
        : "currently unrated";
  const costText =
    record.cost_for_two !== null
      ? `approx. INR ${record.cost_for_two} for two`
      : "pricing unavailable";

  const extras: string[] = [];
  if (record.dish_liked.length > 0) {
    extras.push(`popular for ${record.dish_liked.slice(0, 2).join(" and ")}`);
  }
  if (request.online_order && record.online_order) extras.push("supports online ordering");
  if (request.book_table && record.book_table) extras.push("offers table booking");

  const extraClause = extras.length > 0 ? `; ${extras.join(", ")}` : "";
  return `${record.name} in ${record.location} serves ${cuisinesText}, ${ratingText} at ${costText}${extraClause}.`;
}

/** [4] Build a fallback summary banner noting applied filter relaxations if any. */
function buildDeterministicSummary(
  items: readonly RecommendationItem[],
  request: RecommendationRequest,
  appliedRelaxations: readonly string[],
): string {
  if (items.length === 0) {
    return "No matching restaurants were found for the requested filters.";
  }

  const area = request.location || "Bengaluru";
  const topPick = items[0];
  const relaxationNote =
    appliedRelaxations.length > 0
      ? ` Filters were relaxed (${appliedRelaxations.join("; ")}) to widen matches.`
      : "";

  return `Showing ${items.length} grounded restaurant recommendation${items.length === 1 ? "" : "s"} in ${area}${topPick ? `, led by ${topPick.name}` : ""}.${relaxationNote}`;
}

/** [5] Merge verified SQLite facts (rating, cost, address, url) with LLM tags & explanation. */
function hydrateItem(
  canonical: RestaurantRecord,
  rank: number,
  fitTags: string[],
  explanation: string,
): RecommendationItem {
  return {
    rank,
    id: canonical.id,
    name: canonical.name,
    location: canonical.location,
    address: canonical.address,
    url: canonical.url,
    cuisines: canonical.cuisines,
    rest_type: canonical.rest_types,
    rating: canonical.rating,
    is_new: canonical.is_new,
    votes: canonical.votes,
    cost_for_two: canonical.cost_for_two,
    online_order: canonical.online_order,
    book_table: canonical.book_table,
    dish_liked: canonical.dish_liked,
    fit_tags: fitTags,
    explanation,
  };
}

/**
 * [6] Validates LLM recommendations against the candidate allowlist, deduplicates IDs,
 * hydrates all canonical facts from DB records, and deterministically backfills/falls back if needed.
 */
export function groundAndHydrateRecommendations(input: GroundingInput): GroundingResult {
  const targetCount = Math.min(input.request.top_k, input.candidates.length);
  const candidateMap = new Map<string, RestaurantRecord>();
  for (const candidate of input.candidates) {
    candidateMap.set(candidate.id, candidate);
  }

  const rejectedIds: string[] = [];
  const seenIds = new Set<string>();
  const groundedEntries: Array<{
    id: string;
    fitTags: string[];
    explanation: string;
  }> = [];

  let llmSummary: string | null = null;
  let parseError: string | undefined;
  let fallbackUsed = false;

  if (input.rawLlmText && input.rawLlmText.trim().length > 0) {
    try {
      const cleaned = stripMarkdownJsonFences(input.rawLlmText);
      const parsedJson: unknown = JSON.parse(cleaned);
      const validated = LLMRecommendationResponseSchema.safeParse(parsedJson);

      if (!validated.success) {
        parseError = validated.error.issues.map((i) => i.message).join("; ");
        fallbackUsed = true;
      } else {
        llmSummary = validated.data.summary;
        const ordered = [...validated.data.recommendations].sort((a, b) => a.rank - b.rank);

        for (const item of ordered) {
          if (groundedEntries.length >= targetCount) break;
          if (!candidateMap.has(item.restaurant_id)) {
            rejectedIds.push(item.restaurant_id);
            continue;
          }
          if (seenIds.has(item.restaurant_id)) {
            continue;
          }
          seenIds.add(item.restaurant_id);
          groundedEntries.push({
            id: item.restaurant_id,
            fitTags: item.fit_tags.slice(0, 4),
            explanation: item.explanation,
          });
        }
      }
    } catch (error) {
      parseError = error instanceof Error ? error.message : "Invalid JSON from LLM";
      fallbackUsed = true;
    }
  } else {
    fallbackUsed = true;
  }

  // Backfill or fall back deterministically using pre-scored candidates
  if (groundedEntries.length < targetCount) {
    fallbackUsed = true;
    for (const candidate of input.candidates) {
      if (groundedEntries.length >= targetCount) break;
      if (seenIds.has(candidate.id)) continue;
      seenIds.add(candidate.id);
      groundedEntries.push({
        id: candidate.id,
        fitTags: buildFallbackFitTags(candidate, input.request),
        explanation: buildDeterministicExplanation(candidate, input.request),
      });
    }
  }

  // Canonical DB lookup ensures factual attributes always come straight from SQLite
  const requestedIds = groundedEntries.map((entry) => entry.id);
  const canonicalDbMap = input.lookupCanonical ? input.lookupCanonical(requestedIds) : candidateMap;

  const recommendations: RecommendationItem[] = [];
  for (const entry of groundedEntries) {
    const canonical = canonicalDbMap.get(entry.id) ?? candidateMap.get(entry.id);
    if (!canonical) continue;
    recommendations.push(
      hydrateItem(canonical, recommendations.length + 1, entry.fitTags, entry.explanation),
    );
  }

  const summary =
    llmSummary && !parseError && groundedEntries.length > 0 && rejectedIds.length < targetCount
      ? llmSummary
      : buildDeterministicSummary(recommendations, input.request, input.appliedRelaxations);

  return {
    summary,
    recommendations,
    fallbackUsed,
    rejectedIds,
    parseError,
  };
}
