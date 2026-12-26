# Phase 1 Evaluation: Data Ingestion, Cleaning & Catalog Storage (ETL + SQLite/FTS5)

**Reference:** [implementation-plan.md](../implementation-plan.md#phase-1-data-ingestion-cleaning--catalog-storage-etl--sqlitefts5) | **Edge Cases:** [edgecase.md](../edgecase.md#1-phase-1-data-ingestion-cleaning--deduplication-etl)

---

## 1. Evaluation Criteria

- **Field Parsing Robustness (`cleaners.ts`):** All real-world Zomato CSV quirks (`"NEW"`, `"-"`, `"4.1 /5"`, `"1,200"`, stringified `reviews_list` tuples, messy comma lists) parse without uncaught exceptions.
- **Deduplication Accuracy (`deduplicator.ts`):**
  - Duplicate rows for the same restaurant across `listed_in(type)` or `listed_in(city)` collapse into a single canonical row (`sha256(normalized_name + "|" + normalized_address)`).
  - Distinct branches of chain restaurants (same `name`, different `address`/`location`) remain separate records.
  - Bayesian `quality_score` is computed accurately ($m = 50$).
- **SQLite + FTS5 Readiness (`schema.ts`):** `restaurants` table, B-tree indexes, and `restaurants_fts` virtual table build cleanly and support full-text queries.
- **Atomicity & Idempotency (`ingest.ts` / `buildDb.ts`):** Repeated `npm run build:db` runs produce identical counts and write via temp-DB atomic swap so partial downloads never corrupt the catalog.

---

## 2. Verification Checks & Pass Gates

| Check | Command / Method | Pass Threshold |
| :--- | :--- | :--- |
| Cleaner unit tests | `cd backend && npx vitest run tests/cleaners.test.ts` | 100% pass (covers all `EC-1.1`–`EC-1.4` inputs) |
| Deduplicator unit tests | `cd backend && npx vitest run tests/deduplicator.test.ts` | 100% pass (merge rules + chain preservation) |
| Full ETL build | `cd backend && npm run build:db` | Exit code `0`; logs raw count (~51.7k) and deduplicated count (~8k–15k) |
| Rating & cost sanity SQL | `SELECT COUNT(*) FROM restaurants WHERE rating < 0 OR rating > 5 OR cost_for_two < 0` | `0` invalid rows |
| FTS5 smoke query | `SELECT COUNT(*) FROM restaurants_fts WHERE restaurants_fts MATCH 'biryani'` | Returns `> 0` matches with 0 SQL errors |
| Idempotency check | Re-run `npm run build:db` | Identical row count, 0 errors |

---

## 3. Edge-Case Verification Matrix

| Edge Case ID | Test Scenario | Expected Result |
| :--- | :--- | :--- |
| **EC-1.1** | `rate` = `"NEW"`, `"-"`, `"4.1 /5"`, `null` | `"NEW"` → `rating: null, is_new: true`; `"-"`/`null` → `rating: null, is_new: false`; `"4.1 /5"` → `4.1` |
| **EC-1.2** | `approx_cost` = `"1,200"`, `"0"`, `""` | `"1,200"` → `1200, medium`; `"0"`/`""` → `null, null` |
| **EC-1.3** | `"North Indian, north indian, , Chinese"` | Clean deduplicated list `["North Indian", "Chinese"]` |
| **EC-1.4** | Stringified `reviews_list` with `\n`, quotes, emojis | Parsed cleanly without `eval()`, capped at ~350 chars |
| **EC-1.5 & EC-1.6** | Same venue in `Delivery` + `Dine-out` vs two branches in different areas | Same branch merges; different branches stay distinct |
| **EC-1.7** | Missing `address` on row | Uses `normalized_name + "|" + normalized_location` key |
| **EC-1.8** | Interrupted HF download | Temp DB discarded; existing DB untouched; cache fallback works |

---

## 4. Sign-Off Checklist

- [x] `tests/cleaners.test.ts` and `tests/deduplicator.test.ts` pass 100%
- [x] `npm run build:db` completes cleanly and is idempotent
- [x] SQLite `restaurants` + `restaurants_fts` verified with sanity queries
