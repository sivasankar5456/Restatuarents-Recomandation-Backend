# Phase 7 Evaluation: Persona-Driven End-to-End QA, Golden Queries & Documentation

**Reference:** [implementation-plan.md](../implementation-plan.md#phase-7-persona-driven-end-to-end-qa-performance-tuning--documentation) | **Edge Cases:** [edgecase.md](../edgecase.md#7-phase-7-persona--operational-edge-cases)

---

## 1. Evaluation Criteria

- **Full Automated Suite:** All backend unit, integration, grounding, hardening, and API tests pass together with the frontend production build.
- **Persona Coverage (`P1`–`P5`):** Every target user persona defined in [implementation-plan.md](../implementation-plan.md#target-user-personas) receives accurate, grounded, and contextually relevant recommendations.
- **Operational Readiness:** Concurrent `build:db` safety (`EC-7.3`) and UTF-8 (`₹`) rendering (`EC-7.4`) work across terminal, API, and Web UI.
- **Fresh-Setup Reproducibility:** A developer following `backend/README.md` and `frontend/README.md` can build the database, start backend + frontend (or CLI), and run queries cleanly from scratch.

---

## 2. Persona-Driven Golden Evaluation Matrix

| Persona & Case | Input Query | Expected Behavior & Pass Gate |
| :--- | :--- | :--- |
| **P1: Budget Quick Diner** | `location: "Indiranagar"`, `budget: "low"`, `cuisines: ["South Indian"]`, `prefs: "quick service, online order"` | Prioritizes `Quick Bites` / `online_order: true` spots `<= ₹500`; grounded ratings & costs match SQLite. |
| **P2: Family Dinner Planner** | `location: "Koramangala"`, `budget: "medium"`, `cuisines: ["Italian"]`, `min_rating: 4.0`, `prefs: "family-friendly, table booking"` | Strict match (`applied_relaxations: []`); returns verified Koramangala venues (`₹501–1200`, `>= 4.0`); explanations cite family/seating cues. |
| **P3: Date-Night / Fine Dining** | `location: "Bangalore"`, `budget: "high"`, `min_rating: 4.3`, `book_table: true`, `prefs: "romantic ambiance"` | Searches city-wide; prioritizes `Fine Dining` / `Lounge` with `book_table: true` and ambiance review cues. |
| **P4: Dish & Café Explorer** | `location: "Jayanagar"`, `budget: "medium"`, `cuisines: ["Cafe"]`, `prefs: "pasta, coffee, desserts"` | Matches `dish_liked` / `review_highlights` via FTS5; explanations call out specific liked dishes. |
| **P5: Unfamiliar / Out-of-City Visitor** | `location: "Delhi"`, `budget: "medium"`, `cuisines: ["North Indian"]` | Returns `unsupported_location` cleanly with supported Bengaluru areas (zero hallucinated Delhi spots). |
| **P5-B: Conflicting Constraints (`EC-7.1`)** | `location: "BTM"`, `budget: "low"`, `cuisines: ["Japanese"]`, `min_rating: 4.5` | Triggers relaxation ladder cleanly; UI/API reports `applied_relaxations`; zero invented restaurants. |

---

## 3. Final Release Gates

| Check | Command / Method | Pass Threshold |
| :--- | :--- | :--- |
| Full backend test suite | `cd backend && npx vitest run` | 100% pass, 0 skipped assertions |
| Frontend production build | `cd frontend && npm run build` | Exit code `0`, 0 errors |
| Grounding audit (`P1`–`P5`) | Compare returned JSON fields vs SQLite records | `0%` ungrounded IDs; `100%` canonical field match |
| Latency check | Measure `P1`–`P4` (uncached LLM + warm cache) | Uncached `< 4.0 s` typical; DB stage `< 50 ms`; cached `< 20 ms` |
| Operational edge cases (`EC-7.3`, `EC-7.4`) | Verify `₹` UTF-8 rendering + atomic/WAL DB safety | Clean `₹` display in CLI & Web UI; safe DB rebuild |
| Clean-setup dry run | Follow `backend/README.md` & `frontend/README.md` commands end-to-end | Database builds, API/CLI/Web UI all start and respond cleanly |

---

## 4. Sign-Off Checklist

- [x] All backend Vitest suites and frontend production build pass
- [x] All 5 persona scenarios (`P1`–`P5` + `P5-B`) pass grounding, relevance, and latency gates
- [x] `backend/README.md` & `frontend/README.md` tested end-to-end from a clean setup
