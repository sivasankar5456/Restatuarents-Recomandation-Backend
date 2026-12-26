# Phase-Wise Implementation Plan: AI-Powered Restaurant Recommendation System

This implementation plan breaks down the build of the **AI-Powered Restaurant Recommendation System (Zomato Use Case)** into 8 incremental, verifiable phases starting at **Phase 0** (`Phase 0`–`Phase 7`), based on [problemStatment.md](./problemStatment.md) and [architecture.md](./architecture.md).

---

## Target User Personas

These personas guide preference UX, LLM prompt reasoning, and end-to-end acceptance evaluation:

| ID | Persona | Primary Goals & Constraints | Key Signals Used |
| :--- | :--- | :--- | :--- |
| **P1** | **Budget-Conscious Quick Diner** | Fast, affordable meal (`low` budget `<= ₹500`) near work/college with online ordering | `cost_for_two`, `Quick Bites`, `online_order`, `review_highlights` |
| **P2** | **Family Dinner Planner** | Comfortable seating, reliable ratings (`>= 4.0`), moderate spend (`medium`), table booking | `Casual Dining`, `Buffet`, `book_table`, `votes`, `rating` |
| **P3** | **Date-Night / Fine-Dining Seeker** | Ambiance-focused, top-rated (`>= 4.3`), `high` budget, table reservation | `Fine Dining`, `Lounge`, `book_table`, `review_highlights` |
| **P4** | **Dish & Café Explorer** | Specific dishes/cuisines (e.g., pasta, filter coffee, desserts) in lively neighborhoods | `dish_liked`, `cuisines`, `Cafe`, FTS5 keyword match |
| **P5** | **Out-of-City / Unfamiliar Visitor** | Enters broad city (`"Bangalore"`) or unsupported city (`"Delhi"`), or over-constrained filters | Location resolver (`unsupported_location`), relaxation ladder |

---

## Phase Overview

| Phase | Focus Area | Primary Output | Eval File |
| :--- | :--- | :--- | :--- |
| **Phase 0** | Foundation, Personas, Scaffolding, CI Baseline & Contracts | `backend/` + `frontend/` scaffolds, lint/CI workflow, Zod contracts | [phase-0.md](./eval/phase-0.md) |
| **Phase 1** | Data Ingestion & Storage (ETL + SQLite/FTS5) | `npm run build:db`, cleaned/deduplicated SQLite + FTS5 catalog | [phase-1.md](./eval/phase-1.md) |
| **Phase 2** | Filtering, Relaxation Cascade & Pre-Scorer | `RestaurantRepository` + Bayesian & FTS5 Top-`M` selector | [phase-2.md](./eval/phase-2.md) |
| **Phase 3** | LLM Engine, Grounding & Fallback | Prompt builder, `LLMClient`, grounding hydrator, LRU cache | [phase-3.md](./eval/phase-3.md) |
| **Phase 4** | HTTP REST API & CLI UI | Express/Fastify endpoints (`/health`, `/metadata`, `/recommendations`) + `cli.ts` | [phase-4.md](./eval/phase-4.md) |
| **Phase 5** | Frontend Web UI (React + Vite) | Preference form (with persona presets), banners, recommendation cards | [phase-5.md](./eval/phase-5.md) |
| **Phase 6** | Security Hardening, Observability & Full CI Pipeline | Security middleware, telemetry/redaction, graceful shutdown, full CI | [phase-6.md](./eval/phase-6.md) |
| **Phase 7** | Persona-Driven E2E QA, Tuning & Documentation | Persona `P1`–`P5` verification, latency tuning, root `README.md` | [phase-7.md](./eval/phase-7.md) |

---

## Phase 0: Foundation, Personas, Project Scaffolding, CI Baseline & Contracts

**Goal:** Establish the target personas, TypeScript/Node.js backend, React/Vite frontend workspace, linting, baseline CI workflow, shared configuration, and strict Zod data contracts before writing feature logic.

### Tasks
1. Lock target user personas (**P1–P5**) and map their required signals to dataset fields.
2. Initialize `backend/` (`package.json`, `tsconfig.json`, `vitest.config.ts`) with core dependencies:
   - Runtime: `express` (or `fastify`), `zod`, `better-sqlite3`, `csv-parse`, `lru-cache`, `pino`, `dotenv`, LLM SDK (`groq-sdk`).
   - Dev/Test: `typescript`, `tsx`, `vitest`, `supertest`, `eslint`, `prettier`, `@types/*`.
3. Initialize `frontend/` (`React + Vite + TypeScript`) as a separate Git repository alongside `backend/`, each with its own `.gitignore` (ignoring `node_modules/`, `dist/`, `.env`, and `backend/data/*.db`, `backend/data/cache/`).
4. Create isolated env templates: `backend/.env.example` (focused on server-only `LLM_API_KEY`, `GROQ_BASE_URL`, `GROQ_MODEL`, and optional `PORT`; timeout and data paths default cleanly in `config.ts`) and `frontend/.env.example` (browser-safe `VITE_API_BASE_URL` only).
5. Add baseline per-repo CI workflows (`backend/.github/workflows/ci.yml` and `frontend/.github/workflows/ci.yml`) running lint, `tsc --noEmit`, `vitest run`, and Vite build on pull requests and pushes.
6. Implement `backend/src/config.ts`:
   - Load and validate environment variables.
   - Define configurable budget thresholds (`low <= 500`, `medium: 501–1200`, `high > 1200`) and pipeline constants (`MIN_CANDIDATES = 5`, `TOP_M_FOR_LLM = 18`, `DEFAULT_TOP_K = 5`).
7. Implement `backend/src/models/schemas.ts`:
   - Zod schemas and TypeScript types for `RestaurantRecord`, `RecommendationRequest`, `LLMRecommendationResponse`, and `RecommendationApiResponse`.

### Exit Criteria
- `npx tsc --noEmit` and `eslint` pass in `backend/`.
- `vitest run` executes cleanly on baseline schema validation tests, and CI workflow config is valid.

---

## Phase 1: Data Ingestion, Cleaning & Catalog Storage (ETL + SQLite/FTS5)

**Goal:** Build the offline/startup ETL pipeline to ingest `ManikaSaini/zomato-restaurant-recommendation` from Hugging Face, normalize messy fields, deduplicate listings, and populate SQLite + FTS5.

### Tasks
1. Implement `backend/src/etl/cleaners.ts`:
   - `parseRating(raw)`: `"4.1/5"` → `4.1`; `"NEW"`, `"-"`, empty → `null` + `is_new` flag.
   - `parseCost(raw)`: `"1,200"` → `1200`; assign `budget_tier` (`low`, `medium`, `high`, or `null`).
   - `parseListField(raw)`: Split and trim comma-separated values for `cuisines`, `rest_type`, `listed_in(type)`, `dish_liked`.
   - `parseBoolean(raw)`: `"Yes"` / `"No"` → `true` / `false` for `online_order`, `book_table`.
   - `extractReviewHighlights(raw)`: Parse `(rating, review)` snippets, strip escapes/noise, deduplicate, and cap total length (~350 chars) for prompt token efficiency.
2. Implement `backend/src/etl/deduplicator.ts`:
   - Generate deterministic `id` via `sha256(normalized_name + "|" + normalized_address)` (fallback to `normalized_name + "|" + location`).
   - Merge duplicate rows across `listed_in(type)`/`listed_in(city)` (max `votes`, highest valid `rating`, union of `cuisines`, `rest_types`, `dish_liked`, logical `OR` for booleans, merged review snippets).
   - Compute Bayesian `quality_score` using dataset mean rating $C$ and smoothing factor $m = 50$.
3. Implement `backend/src/db/schema.ts`:
   - Create `restaurants` table, B-tree indexes (`location`, `city_zone`, `budget_tier`, `rating`), and `restaurants_fts` FTS5 virtual table.
4. Implement `backend/src/etl/ingest.ts` & `backend/scripts/buildDb.ts`:
   - Download/stream dataset CSV from Hugging Face (with optional local snapshot caching under `backend/data/cache/` so rebuilds are fast/offline-friendly).
   - Wire `npm run build:db` to execute cleaning, deduplication, and transactional SQLite batch inserts.

### Exit Criteria
- Unit tests (`tests/cleaners.test.ts`, `tests/deduplicator.test.ts`) pass for all malformed/edge-case values.
- Running `npm run build:db` produces a populated SQLite database with FTS5 index and logs raw vs. deduplicated row counts.

---

## Phase 2: Repository Layer — Filtering, Relaxation Cascade & Pre-Scoring

**Goal:** Implement fast deterministic querying, geographic validation, the 4-level constraint relaxation ladder, and Top-`M` candidate selection.

### Tasks
1. Implement `backend/src/db/repository.ts`:
   - `getMetadata()`: Return distinct `locations` (with venue counts), `city_zones`, `cuisines`, and `budget_tiers`.
   - `resolveLocation(input)`: Case-insensitive exact → fuzzy/substring match against `location` and `city_zone`; treat `"Bangalore"` / `"Bengaluru"` / `"All"` as city-wide; return `unsupported_location` status for out-of-dataset cities (e.g., `"Delhi"`).
   - `findCandidates(query)`: Execute strict SQL filtering (`location`, `budget`/`cost_for_two`, `cuisines`, `min_rating`, `online_order`, `book_table`).
   - **Relaxation Ladder:** When strict matches `< MIN_CANDIDATES`:
     - Level 1: Relax `min_rating` by `0.3`.
     - Level 2: Expand to adjacent budget tier (`+25%` cost ceiling).
     - Level 3: Expand specific `location` to `city_zone`.
     - Level 4: Return empty result with suggested filter adjustments.
     - Track every triggered step in `applied_relaxations`.
2. Implement `backend/src/engine/preScorer.ts`:
   - Score filtered candidates using `quality_score`, exact vs. partial cuisine match bonus, and FTS5 / keyword overlap between `preferences` text and `rest_types`, `dish_liked`, `review_highlights`, `online_order`, `book_table`.
   - Trim pool to Top `M` (15–20) candidates.

### Exit Criteria
- Integration tests (`tests/repository.test.ts`) pass against a seeded SQLite test DB covering strict filtering, each relaxation level, unsupported cities, and Top-`M` ordering.
- Filter queries execute in `< 50 ms`.

---

## Phase 3: LLM Recommendation Engine, Grounding & Fallback

**Goal:** Connect the pre-scored candidate pool to the external LLM API with strict grounding guarantees, structured JSON output, caching, and resilient fallback.

### Tasks
1. Implement `backend/src/engine/promptBuilder.ts`:
   - Serialize Top `M` candidates into compact JSON (~120–180 tokens/restaurant) containing only decision-relevant fields.
   - Construct system prompt enforcing: recommend **only** from provided `candidates` by exact `id`, never invent venues/prices/ratings, reason over qualitative preferences, and acknowledge `applied_relaxations` if non-empty.
2. Implement `backend/src/engine/llmClient.ts`:
   - Define provider-agnostic `LLMClient` interface with structured JSON generation, configurable timeout, and retry on transient errors.
   - Implement primary Groq adapter via `groq-sdk` (`openai/gpt-oss-120b`, `response_format: { type: "json_object" }`).
3. Implement `backend/src/engine/grounding.ts`:
   - Parse and validate LLM response with Zod.
   - Discard unknown/hallucinated `restaurant_id`s and deduplicate repeated IDs.
   - Hydrate canonical fields (`name`, `location`, `address`, `cuisines`, `rating`, `votes`, `cost_for_two`, `online_order`, `book_table`, `dish_liked`, `url`) directly from SQLite records.
   - Backfill or fully fall back to deterministic Top-`K` pre-scorer order with template explanations if the LLM errors, times out, or returns insufficient valid IDs.
4. Implement `backend/src/engine/recommender.ts`:
   - Orchestrate the full cascade pipeline (`resolveLocation` → `findCandidates` → `preScore` → `promptBuilder` → `llmClient` → `grounding`).
   - Add `lru-cache` (keyed by normalized request) and `pino` structured logging (candidate counts, relaxation level, LLM latency, token usage, fallback flag).

### Exit Criteria
- `tests/grounding.test.ts` verifies: hallucinated IDs are stripped, canonical DB fields override LLM text, and LLM failures/timeouts cleanly trigger deterministic fallback.

---

## Phase 4: HTTP REST API & CLI UI

**Goal:** Expose the cascade recommendation engine over both an HTTP REST API and a terminal CLI client.

### Tasks
1. Implement `backend/src/api/routes.ts`, `backend/src/app.ts`, and `backend/src/server.ts`:
   - `GET /health` — DB status, restaurant count, and health check.
   - `GET /api/v1/metadata` — dynamic locations, city zones, cuisines, and budget tiers.
   - `POST /api/v1/recommendations` — Zod request validation, cascade invocation, structured error responses (`400` validation error, clear `unsupported_location` payload).
2. Implement `backend/src/cli.ts`:
   - Accept flags (`--location`, `--budget`, `--cuisine`, `--min-rating`, `--prefs`, `--top-k`) or interactive prompts.
   - Support calling `RecommenderService` directly in-process (default) or targeting a running HTTP server (`--api-url`).
   - Print formatted recommendation summary and ranked restaurant details in the terminal.

### Exit Criteria
- `tests/api.test.ts` (`supertest`) passes for `/health`, `/api/v1/metadata`, and `/api/v1/recommendations` (valid, relaxed, invalid payload, and unsupported city cases).
- CLI command returns formatted grounded recommendations end-to-end.

---

## Phase 5: Frontend Web UI (React + Vite + TypeScript)

**Goal:** Build a clean, responsive web interface for collecting user preferences and displaying grounded AI recommendations.

### Tasks
1. Implement `frontend/src/api/client.ts` with typed wrappers for `GET /api/v1/metadata` and `POST /api/v1/recommendations`.
2. Build `PreferenceForm` component:
   - Searchable **Location** dropdown (populated dynamically from metadata + Bengaluru city-wide option).
   - **Budget** segmented control (`Any`, `Low ≤ ₹500`, `Medium ₹501–₹1,200`, `High > ₹1,200`).
   - **Cuisine** multi-select autocomplete chips.
   - **Minimum Rating** slider (`0.0`–`4.5`).
   - **Additional Preferences** quick-toggle chips (`Family-friendly`, `Quick service`, `Table booking`, `Online ordering`) + free-text input.
3. Build `SummaryBanner` component:
   - Displays AI comparison summary, applied constraint relaxation notices, or helpful unsupported-location guidance.
4. Build `RecommendationCard` component:
   - Displays rank badge, **Restaurant Name**, location & dining type, **Rating** (`★`) + votes, **Estimated Cost** (for two), **Cuisine** tags, service badges, popular dishes (`dish_liked`), and the **AI-Generated Explanation**.
5. Add loading states, empty-state messaging, and responsive CSS layout.

### Exit Criteria
- `npm run build` succeeds in `frontend/` with zero TypeScript errors.
- Manual UI flow verified against running Node.js backend across strict matches, relaxed matches, and fallback/empty states.

---

## Phase 6: Security Hardening, Observability & Full CI Pipeline

**Goal:** Harden the API against abuse and leaks, add end-to-end structured telemetry, and enforce offline-safe automated CI checks across every PR.

### Tasks
1. **API Security Hardening (`backend/src/middleware/`):**
   - Add `helmet` security headers and strict `cors` origin allowlisting (`CORS_ORIGIN`).
   - Enforce JSON body size limit (e.g., `16kb`) and per-IP rate limiting (e.g., `express-rate-limit` on `/api/v1/recommendations`) to protect LLM quota.
   - Sanitize error responses so stack traces, SQL errors, and provider internals never leak to clients.
   - Implement graceful shutdown on `SIGINT`/`SIGTERM` (close HTTP server, flush logs, close SQLite connection cleanly).
2. **Observability & Telemetry (`pino` + metrics):**
   - Attach a unique `requestId` (`x-request-id`) to every request and propagate it across all log lines.
   - Configure `pino` redaction rules (`redact: ["req.headers.authorization", "*.apiKey", "*.LLM_API_KEY"]`) so credentials are never logged.
   - Record stage-level latency breakdown (`db_ms`, `prescore_ms`, `llm_ms`, `total_ms`), LLM token usage, relaxation rate, cache hit/miss, and fallback count; expose lightweight operational summary on `/health` or `/metrics`.
3. **Full CI Automation (`backend/.github/workflows/ci.yml` & `frontend/.github/workflows/ci.yml`):**
   - Run backend `eslint`, `tsc --noEmit`, and full `vitest` suite against a small deterministic fixture dataset/mocked `LLMClient` (zero external network or live API key required in CI).
   - Run frontend `eslint`, `tsc --noEmit`, and `npm run build`.
   - Run `npm audit --audit-level=high` (or dependency check) in CI.

### Exit Criteria
- Rate limiters, payload size caps, CORS, and `pino` redaction verified via automated tests (`tests/hardening.test.ts`).
- Full CI workflow executes cleanly offline with deterministic fixture DB and mocked LLM.

---

## Phase 7: Persona-Driven End-to-End QA, Performance Tuning & Documentation

**Goal:** Validate system quality across all target user personas (`P1`–`P5`), tune latency/prompts, and finalize developer documentation.

### Tasks
1. Run full automated suite (`vitest run`) across ETL, repository, grounding, hardening, and API tests alongside frontend build.
2. Execute Persona-Driven End-to-End QA across **P1–P5** (plus out-of-dataset city `"Delhi"`):
   - Confirm `100%` of returned restaurants, ratings, and prices match SQLite records.
   - Verify persona relevance (e.g., `P1` prioritizes low-cost quick bites, `P2` highlights family/table-booking options, `P5` triggers clean relaxation or `unsupported_location`).
   - Tune prompt conciseness, review snippet length, and `TOP_M_FOR_LLM` if uncached latency exceeds `~3–4 s`.
3. Add `backend/README.md` (and `frontend/README.md`) with:
   - Prerequisites (Node.js 20+, LLM API key).
   - Setup commands (`npm install`, `npm run build:db`, running backend API, running CLI UI, running frontend dev server).
   - Example `.env` configuration, CI overview, and API usage examples.

### Exit Criteria
- All automated backend tests and frontend production build pass.
- All 5 persona scenarios (`P1`–`P5`) pass grounding, relevance, and latency checks, and fresh setup works from `README.md`.
