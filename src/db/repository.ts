/**
 * Pipeline Step 2 (SQLite Query) — Location resolver, FTS5 search, and 4-level relaxation ladder.
 */
import type Database from "better-sqlite3";
import { BUDGET_THRESHOLDS, PIPELINE_CONSTANTS } from "../config.js";
import type {
  BudgetFilter,
  BudgetTier,
  MetadataResponse,
  RecommendationRequest,
  RestaurantRecord,
} from "../models/schemas.js";

interface RawRestaurantRow {
  id: string;
  name: string;
  location: string;
  city_zone: string | null;
  address: string | null;
  url: string | null;
  phone: string | null;
  cuisines: string;
  rest_types: string | null;
  listed_types: string | null;
  rating: number | null;
  is_new: number;
  votes: number;
  cost_for_two: number | null;
  budget_tier: string | null;
  online_order: number;
  book_table: number;
  dish_liked: string | null;
  review_highlights: string | null;
  quality_score: number;
}

export type LocationResolution =
  | { kind: "city_wide" }
  | {
      kind: "matched";
      matchedLocations: string[];
      matchedZones: string[];
      displayLabel: string;
    }
  | {
      kind: "unsupported";
      requested: string;
      supportedLocations: string[];
    };

export interface CandidateSearchResult {
  status: "ok" | "no_matches" | "unsupported_location";
  locationResolution: LocationResolution;
  candidates: RestaurantRecord[];
  ftsScores: Map<string, number>;
  appliedRelaxations: string[];
}

interface QueryConstraints {
  locations: string[] | null;
  cityZones: string[] | null;
  minCost: number | null;
  maxCost: number | null;
  cuisines: string[];
  minRating: number;
  onlineOrder: boolean | null;
  bookTable: boolean | null;
}

const CITY_WIDE_ALIASES = new Set(["", "bangalore", "bengaluru", "all", "all bangalore"]);

const FTS_STOPWORDS = new Set(["and", "or", "not", "near"]);

/** [1] Safely parse JSON string arrays (`cuisines`, `rest_types`, `dish_liked`) stored in SQLite. */
function parseJsonArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** [2] Convert a raw SQLite row into a typed `RestaurantRecord`. */
function mapRowToRecord(row: RawRestaurantRow): RestaurantRecord {
  const tier =
    row.budget_tier === "low" || row.budget_tier === "medium" || row.budget_tier === "high"
      ? (row.budget_tier as BudgetTier)
      : null;

  return {
    id: row.id,
    name: row.name,
    location: row.location,
    city_zone: row.city_zone,
    address: row.address,
    url: row.url,
    phone: row.phone,
    cuisines: parseJsonArray(row.cuisines),
    rest_types: parseJsonArray(row.rest_types),
    listed_types: parseJsonArray(row.listed_types),
    rating: row.rating,
    is_new: row.is_new === 1,
    votes: row.votes,
    cost_for_two: row.cost_for_two,
    budget_tier: tier,
    online_order: row.online_order === 1,
    book_table: row.book_table === 1,
    dish_liked: parseJsonArray(row.dish_liked),
    review_highlights: row.review_highlights,
    quality_score: row.quality_score,
  };
}

/**
 * [3] Extracts sanitized tokens for SQLite FTS5 MATCH queries (prevents syntax errors on symbols/operators).
 */
export function buildSafeFtsQuery(rawPreferences: string): string | null {
  const matches = rawPreferences.match(/[\p{L}\p{N}]+/gu);
  if (!matches) return null;

  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const token of matches) {
    const lower = token.toLowerCase();
    if (lower.length < 2 || FTS_STOPWORDS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    tokens.push(`"${lower}"*`);
    if (tokens.length >= 10) break;
  }

  return tokens.length > 0 ? tokens.join(" OR ") : null;
}

/** [4] Convert budget tier (`low`/`medium`/`high`/`any`) into strict INR cost bounds. */
function budgetToCostBounds(budget: BudgetFilter): {
  minCost: number | null;
  maxCost: number | null;
} {
  switch (budget) {
    case "low":
      return { minCost: null, maxCost: BUDGET_THRESHOLDS.lowMax };
    case "medium":
      return { minCost: BUDGET_THRESHOLDS.mediumMin, maxCost: BUDGET_THRESHOLDS.mediumMax };
    case "high":
      return { minCost: BUDGET_THRESHOLDS.highMin, maxCost: null };
    case "any":
      return { minCost: null, maxCost: null };
  }
}

/** [5] Widen budget bounds by one tier / +25% for Relaxation Level 2. */
function expandBudgetBounds(budget: BudgetFilter): {
  minCost: number | null;
  maxCost: number | null;
  label: string;
} {
  switch (budget) {
    case "low":
      return {
        minCost: null,
        maxCost: BUDGET_THRESHOLDS.mediumMax,
        label: `Expanded budget from low (<= INR ${BUDGET_THRESHOLDS.lowMax}) to include medium (<= INR ${BUDGET_THRESHOLDS.mediumMax})`,
      };
    case "medium":
      return {
        minCost: null,
        maxCost: Math.round(BUDGET_THRESHOLDS.mediumMax * 1.25),
        label: `Expanded budget from medium to <= INR ${Math.round(BUDGET_THRESHOLDS.mediumMax * 1.25)}`,
      };
    case "high":
      return {
        minCost: 800,
        maxCost: null,
        label: "Expanded budget from high (>= INR 1201) to >= INR 800",
      };
    case "any":
      return { minCost: null, maxCost: null, label: "" };
  }
}

/**
 * [6] Provides structured filtering, geographic resolution, relaxation cascade,
 * FTS5 search, and metadata queries over the SQLite restaurant catalog.
 */
export class RestaurantRepository {
  private readonly db: Database.Database;
  private cachedLocations: Array<{ name: string; count: number }> | null = null;
  private cachedZones: string[] | null = null;
  private cachedLocationToZones: Map<string, string[]> | null = null;

  constructor(db: Database.Database) {
    this.db = db;
  }

  /** [6.1] Lazy-cache distinct locations, city zones, and location->zone mappings in memory. */
  private ensureLocationIndex(): {
    locations: Array<{ name: string; count: number }>;
    zones: string[];
    locationToZones: Map<string, string[]>;
  } {
    if (this.cachedLocations && this.cachedZones && this.cachedLocationToZones) {
      return {
        locations: this.cachedLocations,
        zones: this.cachedZones,
        locationToZones: this.cachedLocationToZones,
      };
    }

    const locRows = this.db
      .prepare(
        "SELECT location as name, COUNT(*) as count FROM restaurants GROUP BY location ORDER BY count DESC, name ASC",
      )
      .all() as Array<{ name: string; count: number }>;

    const zoneRows = this.db
      .prepare(
        "SELECT DISTINCT city_zone FROM restaurants WHERE city_zone IS NOT NULL AND TRIM(city_zone) != '' ORDER BY city_zone ASC",
      )
      .all() as Array<{ city_zone: string }>;

    const pairRows = this.db
      .prepare(
        "SELECT DISTINCT location, city_zone FROM restaurants WHERE city_zone IS NOT NULL AND TRIM(city_zone) != ''",
      )
      .all() as Array<{ location: string; city_zone: string }>;

    const locToZones = new Map<string, string[]>();
    for (const pair of pairRows) {
      const existing = locToZones.get(pair.location) ?? [];
      if (!existing.includes(pair.city_zone)) {
        existing.push(pair.city_zone);
        locToZones.set(pair.location, existing);
      }
    }

    this.cachedLocations = locRows;
    this.cachedZones = zoneRows.map((z) => z.city_zone);
    this.cachedLocationToZones = locToZones;

    return {
      locations: this.cachedLocations,
      zones: this.cachedZones,
      locationToZones: this.cachedLocationToZones,
    };
  }

  /** [6.2] Return total restaurant count & dataset version for `/health`. */
  getHealthStats(): { restaurantCount: number; datasetVersion: string | null } {
    const countRow = this.db.prepare("SELECT COUNT(*) as cnt FROM restaurants").get() as {
      cnt: number;
    };
    const metaRow = this.db
      .prepare("SELECT value FROM ingestion_metadata WHERE key = 'dataset_version'")
      .get() as { value: string } | undefined;

    return {
      restaurantCount: countRow.cnt,
      datasetVersion: metaRow?.value ?? null,
    };
  }

  /** [6.3] Return sorted locations, city zones, cuisines, and budget tiers for `/api/v1/metadata`. */
  getMetadata(): MetadataResponse {
    const { locations, zones } = this.ensureLocationIndex();

    const sortedLocations = [...locations].sort((a, b) => a.name.localeCompare(b.name));
    const cuisineRows = this.db.prepare("SELECT cuisines FROM restaurants").all() as Array<{
      cuisines: string;
    }>;

    const cuisineSet = new Set<string>();
    for (const row of cuisineRows) {
      for (const cuisine of parseJsonArray(row.cuisines)) {
        cuisineSet.add(cuisine);
      }
    }

    return {
      locations: sortedLocations,
      city_zones: zones,
      cuisines: Array.from(cuisineSet).sort((a, b) => a.localeCompare(b)),
      budget_tiers: {
        low: { max: BUDGET_THRESHOLDS.lowMax },
        medium: { min: BUDGET_THRESHOLDS.mediumMin, max: BUDGET_THRESHOLDS.mediumMax },
        high: { min: BUDGET_THRESHOLDS.highMin },
      },
    };
  }

  /** [6.4] Match input area: city-wide -> exact -> prefix/substring -> city_zone -> unsupported. */
  resolveLocation(rawInput: string): LocationResolution {
    const trimmed = rawInput.trim();
    const normalized = trimmed.toLowerCase();

    if (CITY_WIDE_ALIASES.has(normalized)) {
      return { kind: "city_wide" };
    }

    const { locations, zones, locationToZones } = this.ensureLocationIndex();
    const supportedLocations = locations.slice(0, 15).map((loc) => loc.name);

    const collectZonesForLocations = (locs: readonly string[]): string[] => {
      const zoneSet = new Set<string>();
      for (const loc of locs) {
        for (const z of locationToZones.get(loc) ?? []) {
          zoneSet.add(z);
        }
      }
      return Array.from(zoneSet);
    };

    // 1. Exact match on location name
    const exactLoc = locations.find((loc) => loc.name.toLowerCase() === normalized);
    if (exactLoc) {
      return {
        kind: "matched",
        matchedLocations: [exactLoc.name],
        matchedZones: collectZonesForLocations([exactLoc.name]),
        displayLabel: exactLoc.name,
      };
    }

    // 2. Prefix / parent-area match (e.g., "koramangala" -> Koramangala 1st..8th Block)
    if (normalized.length >= 2) {
      const prefixMatches = locations
        .filter(
          (loc) =>
            loc.name.toLowerCase().startsWith(`${normalized} `) ||
            loc.name.toLowerCase().includes(normalized),
        )
        .map((loc) => loc.name);

      if (prefixMatches.length > 0) {
        return {
          kind: "matched",
          matchedLocations: prefixMatches,
          matchedZones: collectZonesForLocations(prefixMatches),
          displayLabel: trimmed,
        };
      }
    }

    // 3. Exact or substring match against city_zone
    const zoneMatches = zones.filter(
      (z) => z.toLowerCase() === normalized || z.toLowerCase().includes(normalized),
    );
    if (zoneMatches.length > 0) {
      return {
        kind: "matched",
        matchedLocations: [],
        matchedZones: zoneMatches,
        displayLabel: zoneMatches[0] ?? trimmed,
      };
    }

    return {
      kind: "unsupported",
      requested: trimmed,
      supportedLocations,
    };
  }

  /** [6.5] Query `restaurants_fts` via BM25 to score preference keyword matches. */
  searchFtsMatches(rawPreferences: string): Map<string, number> {
    const ftsQuery = buildSafeFtsQuery(rawPreferences);
    const scoreMap = new Map<string, number>();
    if (!ftsQuery) return scoreMap;

    const rows = this.db
      .prepare(
        "SELECT id, bm25(restaurants_fts) as rank FROM restaurants_fts WHERE restaurants_fts MATCH ? ORDER BY rank ASC LIMIT 200",
      )
      .all(ftsQuery) as Array<{ id: string; rank: number }>;

    for (const row of rows) {
      // SQLite bm25() returns negative scores (more negative = stronger match)
      scoreMap.set(row.id, Math.max(0.1, -row.rank));
    }

    return scoreMap;
  }

  /** [6.6] Run parameterized SQL `WHERE` query ordered by `quality_score DESC, votes DESC`. */
  private queryWithConstraints(constraints: QueryConstraints): RestaurantRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (constraints.locations && constraints.locations.length > 0) {
      const placeholders = constraints.locations.map(() => "?").join(", ");
      clauses.push(`location IN (${placeholders})`);
      params.push(...constraints.locations);
    } else if (constraints.cityZones && constraints.cityZones.length > 0) {
      const placeholders = constraints.cityZones.map(() => "?").join(", ");
      clauses.push(`city_zone IN (${placeholders})`);
      params.push(...constraints.cityZones);
    }

    if (constraints.minCost !== null || constraints.maxCost !== null) {
      clauses.push("cost_for_two IS NOT NULL");
      if (constraints.minCost !== null) {
        clauses.push("cost_for_two >= ?");
        params.push(constraints.minCost);
      }
      if (constraints.maxCost !== null) {
        clauses.push("cost_for_two <= ?");
        params.push(constraints.maxCost);
      }
    }

    if (constraints.minRating > 0) {
      clauses.push("rating IS NOT NULL AND rating >= ?");
      params.push(constraints.minRating);
    }

    if (constraints.onlineOrder !== null) {
      clauses.push("online_order = ?");
      params.push(constraints.onlineOrder ? 1 : 0);
    }

    if (constraints.bookTable !== null) {
      clauses.push("book_table = ?");
      params.push(constraints.bookTable ? 1 : 0);
    }

    if (constraints.cuisines.length > 0) {
      const cuisineClauses = constraints.cuisines.map(() => "LOWER(cuisines) LIKE ?");
      clauses.push(`(${cuisineClauses.join(" OR ")})`);
      for (const cuisine of constraints.cuisines) {
        params.push(`%${cuisine.toLowerCase()}%`);
      }
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const sql = `
      SELECT *
      FROM restaurants
      ${whereSql}
      ORDER BY quality_score DESC, votes DESC
      LIMIT 300
    `;

    const rows = this.db.prepare(sql).all(...params) as RawRestaurantRow[];
    return rows.map(mapRowToRecord);
  }

  /**
   * [6.7] Executes strict filtering followed by a 4-level controlled relaxation ladder
   * whenever fewer than minCandidates results match.
   * (L1: rating -0.3 -> L2: widen budget -> L3: widen to city_zone -> L4: no_matches)
   */
  findCandidates(
    request: RecommendationRequest,
    minCandidates: number = PIPELINE_CONSTANTS.MIN_CANDIDATES,
  ): CandidateSearchResult {
    const locationResolution = this.resolveLocation(request.location);
    if (locationResolution.kind === "unsupported") {
      return {
        status: "unsupported_location",
        locationResolution,
        candidates: [],
        ftsScores: new Map(),
        appliedRelaxations: [],
      };
    }

    const ftsScores = this.searchFtsMatches(request.preferences);
    const { minCost, maxCost } = budgetToCostBounds(request.budget);

    const baseConstraints: QueryConstraints = {
      locations:
        locationResolution.kind === "matched" && locationResolution.matchedLocations.length > 0
          ? locationResolution.matchedLocations
          : null,
      cityZones:
        locationResolution.kind === "matched" && locationResolution.matchedLocations.length === 0
          ? locationResolution.matchedZones
          : null,
      minCost,
      maxCost,
      cuisines: request.cuisines,
      minRating: request.min_rating,
      onlineOrder: request.online_order,
      bookTable: request.book_table,
    };

    let bestRows = this.queryWithConstraints(baseConstraints);
    let committedConstraints: QueryConstraints = { ...baseConstraints };
    const activeConstraints: QueryConstraints = { ...baseConstraints };

    let ratingLabel: string | null = null;
    let budgetLabel: string | null = null;
    let zoneLabel: string | null = null;

    // Level 1: Relax minimum rating by 0.3
    if (bestRows.length < minCandidates && request.min_rating > 0) {
      const relaxedRating = Math.max(0, Math.round((request.min_rating - 0.3) * 10) / 10);
      activeConstraints.minRating = relaxedRating;
      ratingLabel = `Relaxed minimum rating from ${request.min_rating} to ${relaxedRating}`;
      const candidateRows = this.queryWithConstraints(activeConstraints);
      if (candidateRows.length > bestRows.length) {
        bestRows = candidateRows;
        committedConstraints = { ...activeConstraints };
      }
    }

    // Level 2: Expand budget to adjacent tier / +25%
    if (bestRows.length < minCandidates && request.budget !== "any") {
      const expanded = expandBudgetBounds(request.budget);
      activeConstraints.minCost = expanded.minCost;
      activeConstraints.maxCost = expanded.maxCost;
      budgetLabel = expanded.label;
      const candidateRows = this.queryWithConstraints(activeConstraints);
      if (candidateRows.length > bestRows.length) {
        bestRows = candidateRows;
        committedConstraints = { ...activeConstraints };
      }
    }

    // Level 3: Expand specific neighborhood to broader city_zone
    if (
      bestRows.length < minCandidates &&
      locationResolution.kind === "matched" &&
      locationResolution.matchedZones.length > 0 &&
      activeConstraints.locations !== null
    ) {
      activeConstraints.locations = null;
      activeConstraints.cityZones = locationResolution.matchedZones;
      zoneLabel = `Expanded area from ${locationResolution.displayLabel} to nearby zones (${locationResolution.matchedZones.join(", ")})`;
      const candidateRows = this.queryWithConstraints(activeConstraints);
      if (candidateRows.length > bestRows.length) {
        bestRows = candidateRows;
        committedConstraints = { ...activeConstraints };
      }
    }

    const appliedRelaxations: string[] = [];
    if (ratingLabel && committedConstraints.minRating !== baseConstraints.minRating) {
      appliedRelaxations.push(ratingLabel);
    }
    if (
      budgetLabel &&
      (committedConstraints.minCost !== baseConstraints.minCost ||
        committedConstraints.maxCost !== baseConstraints.maxCost)
    ) {
      appliedRelaxations.push(budgetLabel);
    }
    if (
      zoneLabel &&
      committedConstraints.locations === null &&
      baseConstraints.locations !== null
    ) {
      appliedRelaxations.push(zoneLabel);
    }

    // Level 4: No matches remain
    if (bestRows.length === 0) {
      return {
        status: "no_matches",
        locationResolution,
        candidates: [],
        ftsScores,
        appliedRelaxations,
      };
    }

    return {
      status: "ok",
      locationResolution,
      candidates: bestRows,
      ftsScores,
      appliedRelaxations,
    };
  }

  /** [6.8] Fetch canonical DB rows by exact IDs (used in grounding to prevent LLM hallucinations). */
  getByIds(ids: readonly string[]): Map<string, RestaurantRecord> {
    const map = new Map<string, RestaurantRecord>();
    if (ids.length === 0) return map;

    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT * FROM restaurants WHERE id IN (${placeholders})`)
      .all(...ids) as RawRestaurantRow[];

    for (const row of rows) {
      const record = mapRowToRecord(row);
      map.set(record.id, record);
    }
    return map;
  }
}
