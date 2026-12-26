# Phase 2 Evaluation: Repository Layer, Relaxation Cascade & Pre-Scoring

**Reference:** [implementation-plan.md](../implementation-plan.md#phase-2-repository-layer--filtering-relaxation-cascade--pre-scoring) | **Edge Cases:** [edgecase.md](../edgecase.md#2-phase-2-filtering-relaxation-cascade--pre-scoring)

---

## 1. Evaluation Criteria

- **Strict Filter Accuracy (`repository.ts`):** Queries enforce exact `location`, `budget`/`cost_for_two`, `cuisines`, `min_rating`, `online_order`, and `book_table` filters when matches are sufficient.
- **Geographic Transparency:**
  - `"Bangalore"` / `"Bengaluru"` / `"All"` resolve across all dataset venues.
  - Parent neighborhood names (e.g., `"Koramangala"`) match sub-blocks (`"Koramangala 5th Block"`).
  - Out-of-dataset cities (e.g., `"Delhi"`, `"Mumbai"`) return `unsupported_location` metadata with supported Bengaluru areas.
- **Controlled Relaxation Ladder:** Queries returning `< MIN_CANDIDATES` (5) step cleanly through Level 1 (`min_rating - 0.3`) → Level 2 (adjacent budget tier / `+25%`) → Level 3 (`city_zone` expansion) → Level 4 (empty result with suggestions), accurately populating `applied_relaxations`.
- **Pre-Scorer & FTS5 Safety (`preScorer.ts`):** Bayesian `quality_score` prevents low-vote outliers from outranking high-volume favorites; special characters in `preferences` never crash `restaurants_fts`; output is capped at `TOP_M_FOR_LLM` (`18`).
- **Performance:** Filtered retrieval + pre-scoring meets `< 50 ms` p95 latency.

---

## 2. Verification Checks & Pass Gates

| Check | Command / Method | Pass Threshold |
| :--- | :--- | :--- |
| Repository integration tests | `cd backend && npx vitest run tests/repository.test.ts` | 100% pass against seeded SQLite test DB |
| Pre-scorer unit tests | `cd backend && npx vitest run tests/preScorer.test.ts` | 100% pass (Bayesian weighting, cuisine bonus, Top-`M` cap) |
| Latency benchmark | Measure `findCandidates()` + `preScore()` across 20 queries on built DB | `p95 < 50 ms` |
| Metadata completeness check | Inspect `getMetadata()` output | Returns non-empty sorted `locations`, `city_zones`, `cuisines`, `budget_tiers` |

---

## 3. Edge-Case Verification Matrix

| Edge Case ID | Test Scenario | Expected Result |
| :--- | :--- | :--- |
| **EC-2.1** | `location: "Delhi"` or `"Mumbai"` | Returns `unsupported_location` status + Bengaluru location list |
| **EC-2.2** | `"bangalore"`, `"Bengaluru"`, `"koramangala"` | City-wide alias works; `"koramangala"` matches all Koramangala blocks |
| **EC-2.3** | Sparse query (`< 5` strict matches) | Triggers relaxation ladder in order; `applied_relaxations` lists every step used |
| **EC-2.4** | `4.9` (3 votes) vs `4.5` (2,400 votes) | `4.5` (2,400 votes) scores higher via Bayesian `quality_score` |
| **EC-2.5** | `NEW` (`rating: null`) when `min_rating = 4.0` vs `0` | Excluded at `4.0`; allowed at `0` without outranking proven spots |
| **EC-2.6** | `preferences: 'café & grill (fast) - "best" OR quick'` | Sanitized before `MATCH`; executes with 0 SQLite syntax errors |
| **EC-2.7** | Only 2 real matches exist when `top_k = 5` | Returns 2 venues without padding or duplicates |

---

## 4. Sign-Off Checklist

- [x] `tests/repository.test.ts` (and `preScorer.test.ts`) pass 100%
- [x] Relaxation ladder and `unsupported_location` behavior verified
- [x] `p95` retrieval + pre-scoring latency `< 50 ms` on full catalog
