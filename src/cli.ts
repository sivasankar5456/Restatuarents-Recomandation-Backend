/**
 * CLI Entry — Run recommendations in-process (SQLite direct) or against a running server (`--api-url`).
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, resolveBackendPath } from "./config.js";
import { RestaurantRepository } from "./db/repository.js";
import { openDatabase } from "./db/schema.js";
import { createDefaultLogger, RecommenderService } from "./engine/recommender.js";
import {
  RecommendationApiResponseSchema,
  RecommendationRequestSchema,
  type RecommendationApiResponse,
  type RecommendationRequest,
} from "./models/schemas.js";

export interface ParsedCliOptions {
  help: boolean;
  json: boolean;
  apiUrl?: string;
  request: RecommendationRequest;
}

const CLI_HELP = `
AI Restaurant Recommendation CLI

Usage:
  npm run cli -- [options]

Options:
  -l, --location <area>      Bengaluru area or "Bangalore" (default: city-wide)
  -b, --budget <tier>        low | medium | high | any (default: any)
  -c, --cuisine <name>       Cuisine filter (repeatable or comma-separated)
  -r, --min-rating <0..5>    Minimum rating floor (default: 0)
  -p, --prefs <text>         Qualitative preferences (e.g. "family-friendly, quick service")
      --online-order         Require online ordering support
      --book-table           Require table booking support
  -k, --top-k <1..20>        Number of recommendations (default: 5)
      --api-url <url>        Call running HTTP API instead of in-process engine
      --json                 Output raw JSON response
  -h, --help                 Show help
`.trim();

/** [1] Validate numeric CLI flags like `--min-rating` and `--top-k`. */
function parseNumericFlag(value: string | undefined, flagName: string): number | undefined {
  if (value === undefined) return undefined;
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid numeric value for ${flagName}: "${value}"`);
  }
  return num;
}

/**
 * [2] Parses and validates CLI flags into a RecommendationRequest + execution options.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      location: { type: "string", short: "l" },
      budget: { type: "string", short: "b" },
      cuisine: { type: "string", short: "c", multiple: true },
      "min-rating": { type: "string", short: "r" },
      prefs: { type: "string", short: "p" },
      "online-order": { type: "boolean" },
      "book-table": { type: "boolean" },
      "top-k": { type: "string", short: "k" },
      "api-url": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });

  if (values.help) {
    return {
      help: true,
      json: false,
      request: RecommendationRequestSchema.parse({}),
    };
  }

  const rawCuisines = (values.cuisine ?? []).flatMap((item) => item.split(","));
  const minRating = parseNumericFlag(values["min-rating"], "--min-rating");
  const topK = parseNumericFlag(values["top-k"], "--top-k");

  const request = RecommendationRequestSchema.parse({
    location: values.location ?? "",
    budget: values.budget ?? "any",
    cuisines: rawCuisines,
    min_rating: minRating ?? 0,
    preferences: values.prefs ?? "",
    online_order: values["online-order"] ? true : null,
    book_table: values["book-table"] ? true : null,
    top_k: topK ?? 5,
  });

  return {
    help: false,
    json: Boolean(values.json),
    apiUrl: values["api-url"],
    request,
  };
}

/**
 * [3] Formats recommendation results for readable terminal output.
 */
export function formatCliOutput(response: RecommendationApiResponse): string {
  const lines: string[] = [];

  if (response.status === "unsupported_location") {
    lines.push(`Location unavailable: ${response.message ?? response.summary}`);
    if (response.supported_locations && response.supported_locations.length > 0) {
      lines.push(`Supported Bengaluru areas: ${response.supported_locations.join(", ")}`);
    }
    return lines.join("\n");
  }

  if (response.status === "no_matches" || response.recommendations.length === 0) {
    lines.push(response.message ?? "No matching restaurants found.");
    return lines.join("\n");
  }

  if (response.query_metadata.applied_relaxations.length > 0) {
    lines.push(`Filters relaxed: ${response.query_metadata.applied_relaxations.join(" | ")}`);
  }
  lines.push(`Summary: ${response.summary}`);
  lines.push("");

  for (const rec of response.recommendations) {
    const ratingStr =
      rec.rating !== null ? `${rec.rating}/5 (${rec.votes} votes)` : rec.is_new ? "NEW" : "Unrated";
    const costStr = rec.cost_for_two !== null ? `₹${rec.cost_for_two} for two` : "Cost N/A";
    const services = [
      rec.online_order ? "Online Order" : null,
      rec.book_table ? "Table Booking" : null,
    ]
      .filter(Boolean)
      .join(", ");

    lines.push(`${rec.rank}. ${rec.name} — ${rec.location}`);
    lines.push(
      `   Cuisines: ${rec.cuisines.join(", ") || "N/A"} | Rating: ${ratingStr} | Cost: ${costStr}`,
    );
    if (services) lines.push(`   Services: ${services}`);
    if (rec.dish_liked.length > 0)
      lines.push(`   Popular dishes: ${rec.dish_liked.slice(0, 4).join(", ")}`);
    lines.push(`   Why it fits: ${rec.explanation}`);
    lines.push("");
  }

  lines.push(
    `[Done in ${response.query_metadata.latency_ms} ms | fallback=${response.query_metadata.fallback_used}]`,
  );

  return lines.join("\n");
}

/** [4] Call `POST /api/v1/recommendations` when `--api-url` is provided. */
async function fetchFromApi(
  apiUrl: string,
  request: RecommendationRequest,
): Promise<RecommendationApiResponse> {
  const endpoint = `${apiUrl.replace(/\/+$/, "")}/api/v1/recommendations`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`API request failed (${response.status}): ${text || response.statusText}`);
  }

  const json: unknown = await response.json();
  return RecommendationApiResponseSchema.parse(json);
}

/**
 * [5] Executes the CLI in either HTTP API mode (--api-url) or direct in-process mode.
 */
export async function runCli(
  argv: readonly string[],
  io: { stdout: (msg: string) => void; stderr: (msg: string) => void } = {
    stdout: (msg) => console.log(msg),
    stderr: (msg) => console.error(msg),
  },
): Promise<number> {
  let parsed: ParsedCliOptions;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (parsed.help) {
    io.stdout(CLI_HELP);
    return 0;
  }

  try {
    let result: RecommendationApiResponse;

    if (parsed.apiUrl) {
      result = await fetchFromApi(parsed.apiUrl, parsed.request);
    } else {
      const config = loadConfig(process.env, { warn: () => undefined });
      const dbPath = resolveBackendPath(config.dbPath);
      if (!fs.existsSync(dbPath)) {
        throw new Error(
          `Database not found at ${dbPath}. Run \`npm run build:db\` inside backend/ first.`,
        );
      }

      const db = openDatabase(dbPath, { readonly: true });
      try {
        const repository = new RestaurantRepository(db);
        const logger = createDefaultLogger("silent");
        const recommender = new RecommenderService({ repository, config, logger });
        result = await recommender.recommend(parsed.request);
      } finally {
        db.close();
      }
    }

    io.stdout(parsed.json ? JSON.stringify(result, null, 2) : formatCliOutput(result));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const isMainEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMainEntry) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exit(exitCode);
}
