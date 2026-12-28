/**
 * ETL Step 2 — Clean and normalize messy raw CSV fields (ratings, cost, lists, review snippets).
 */
import { BUDGET_THRESHOLDS, PIPELINE_CONSTANTS } from "../config.js";
import type { BudgetTier } from "../models/schemas.js";

export interface ParsedRating {
  rating: number | null;
  isNew: boolean;
}

/**
 * [1] Cleans general text fields by normalizing whitespace and smart quotes.
 */
export function normalizeText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * [2] Produces a lowercase canonical string used inside deduplication keys.
 */
export function normalizeKeyPart(raw: string | null | undefined): string {
  return normalizeText(raw)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * [3] Parses Zomato rating strings such as "4.1/5", "4.1 /5", "NEW", or "-".
 */
export function parseRating(raw: string | null | undefined): ParsedRating {
  const cleaned = normalizeText(raw);
  if (!cleaned || cleaned === "-" || cleaned.toLowerCase() === "nan") {
    return { rating: null, isNew: false };
  }
  if (cleaned.toUpperCase() === "NEW") {
    return { rating: null, isNew: true };
  }

  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*(?:\/\s*5)?$/);
  if (!match || !match[1]) {
    return { rating: null, isNew: false };
  }

  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value < 0 || value > 5) {
    return { rating: null, isNew: false };
  }

  return { rating: Math.round(value * 10) / 10, isNew: false };
}

/**
 * [4] Parses approximate cost for two people (e.g., "1,200" -> 1200).
 */
export function parseCost(raw: string | null | undefined): number | null {
  const cleaned = normalizeText(raw).replace(/,/g, "");
  if (!cleaned) return null;

  const value = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value;
}

/**
 * [5] Maps numeric cost for two into a configured budget tier.
 */
export function deriveBudgetTier(costForTwo: number | null): BudgetTier | null {
  if (costForTwo === null || costForTwo <= 0) return null;
  if (costForTwo <= BUDGET_THRESHOLDS.lowMax) return "low";
  if (costForTwo <= BUDGET_THRESHOLDS.mediumMax) return "medium";
  return "high";
}

/**
 * [6] Parses integer vote counts safely, defaulting to 0.
 */
export function parseVotes(raw: string | number | null | undefined): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
  }
  const cleaned = normalizeText(raw).replace(/,/g, "");
  if (!cleaned) return 0;
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * [7] Parses "Yes"/"No" string flags into booleans.
 */
export function parseBoolean(raw: string | boolean | null | undefined): boolean {
  if (typeof raw === "boolean") return raw;
  const cleaned = normalizeText(raw).toLowerCase();
  return cleaned === "yes" || cleaned === "true" || cleaned === "1";
}

/**
 * [8] Splits comma-separated fields and deduplicates entries case-insensitively.
 */
export function parseListField(raw: string | null | undefined): string[] {
  const cleaned = normalizeText(raw);
  if (!cleaned || cleaned.toLowerCase() === "nan") return [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const part of cleaned.split(",")) {
    const item = part.trim();
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }

  return result;
}

/**
 * [9] Strips query noise from Zomato URLs while keeping valid HTTP(S) links.
 */
export function cleanUrl(raw: string | null | undefined): string | null {
  const cleaned = normalizeText(raw);
  if (!cleaned) return null;
  const base = cleaned.split("?")[0]?.trim() ?? "";
  return base.startsWith("http://") || base.startsWith("https://") ? base : null;
}

/** [10] Strip escaped bytes/noise from a single raw review string. */
function cleanSnippetText(rawBody: string): string {
  return rawBody
    .replace(/\\x[0-9a-fA-F]{2}/g, " ")
    .replace(/\\n/g, " ")
    .replace(/\\r/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\(['"])/g, "$1")
    .replace(/^RATED\s*/i, "")
    .replace(/Ã[^\s]{1,5}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * [11] Parses stringified Python tuple review lists safely without eval() and caps total length.
 */
export function extractReviewHighlights(
  raw: string | null | undefined,
  maxChars: number = PIPELINE_CONSTANTS.MAX_REVIEW_HIGHLIGHTS_CHARS,
): string | null {
  const text = raw?.trim();
  if (!text || text === "[]" || text.toLowerCase() === "nan") {
    return null;
  }

  const tupleRegex = /\(\s*(['"])Rated\s*[\d.]+\1\s*,\s*(['"])([\s\S]*?)\2\s*\)/g;
  const snippets: string[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(tupleRegex)) {
    const body = match[3];
    if (!body) continue;
    const cleaned = cleanSnippetText(body);
    if (cleaned.length < 12) continue;

    const dedupKey = cleaned.toLowerCase().slice(0, 80);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    snippets.push(cleaned);

    if (snippets.length >= 4) break;
  }

  // Fallback for plain-text review strings not formatted as Python tuples
  if (snippets.length === 0) {
    const fallback = cleanSnippetText(text.replace(/^\[|\]$/g, ""));
    if (fallback.length >= 12) {
      snippets.push(fallback);
    }
  }

  if (snippets.length === 0) return null;

  return capSnippets(snippets, maxChars);
}

/**
 * [12] Joins deduplicated review snippets without exceeding the character cap.
 */
export function capSnippets(snippets: readonly string[], maxChars: number): string | null {
  if (snippets.length === 0 || maxChars <= 0) return null;

  let combined = "";
  for (const rawSnippet of snippets) {
    const snippet = rawSnippet.trim();
    if (!snippet) continue;

    const candidate = combined ? `${combined} | ${snippet}` : snippet;
    if (candidate.length <= maxChars) {
      combined = candidate;
      continue;
    }

    const remaining = maxChars - (combined ? combined.length + 3 : 0);
    if (remaining > 25) {
      const truncated = snippet.slice(0, remaining - 3).trimEnd() + "...";
      combined = combined ? `${combined} | ${truncated}` : truncated;
    }
    break;
  }

  return combined || null;
}
