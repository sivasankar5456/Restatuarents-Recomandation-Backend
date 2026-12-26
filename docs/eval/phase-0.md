# Phase 0 Evaluation: Foundation, Personas, Scaffolding, CI Baseline & Contracts

**Reference:** [implementation-plan.md](../implementation-plan.md#phase-0-foundation-personas-project-scaffolding-ci-baseline--contracts) | **Edge Cases:** [edgecase.md](../edgecase.md#0-phase-0-configuration--input-validation-edge-cases)

---

## 1. Evaluation Criteria

- **Persona Alignment:** Target user personas (`P1`–`P5`) are locked and mapped to dataset attributes and evaluation scenarios.
- **Workspace Integrity:** Both `backend/` (Node.js + TypeScript) and `frontend/` (React + Vite + TypeScript) initialize, lint, and type-check cleanly with zero compiler errors.
- **CI Baseline:** `backend/.github/workflows/ci.yml` and `frontend/.github/workflows/ci.yml` run per-repo lint, `tsc`, `vitest`, and build checks on PR/push.
- **Environment & Secret Hygiene:** `backend/.env.example` documents server-only `LLM_API_KEY`, `GROQ_BASE_URL`, `GROQ_MODEL` (and optional `PORT`) while `config.ts` provides sensible defaults for timeout/paths, `frontend/.env.example` holds only public `VITE_API_BASE_URL`, and `.gitignore` files exclude `.env`, `node_modules/`, `backend/data/*.db`, and `backend/data/cache/`.
- **Configuration & Schema Strictness (`config.ts`, `models/schemas.ts`):** Budget tier thresholds (`low <= 500`, `medium: 501–1200`, `high > 1200`) and Zod schemas enforce valid types, bounds (`min_rating` in `0..5`, `top_k` bounds, `preferences` max length `500`), and whitespace trimming.

---

## 2. Verification Checks & Pass Gates

| Check | Command / Method | Pass Threshold |
| :--- | :--- | :--- |
| Backend TypeScript & lint check | `cd backend && npx tsc --noEmit && npm run lint` | Exit code `0`, 0 errors |
| Frontend TypeScript check | `cd frontend && npx tsc --noEmit` | Exit code `0`, 0 errors |
| Schema & config unit tests | `cd backend && npx vitest run tests/schemas.test.ts` | 100% pass, 0 skipped |
| CI workflow syntax check | Inspect `backend/.github/workflows/ci.yml` & `frontend/.github/workflows/ci.yml` | Valid triggers, jobs, and commands |
| Secret / gitignore hygiene | Run `git status` in `backend/` and `frontend/` | Separate `.git` repos; no `.env`, `*.db`, or `node_modules/` tracked |

---

## 3. Edge-Case Verification Matrix

| Edge Case ID | Test Scenario | Expected Result |
| :--- | :--- | :--- |
| **EC-0.1** | Missing `LLM_API_KEY` at config load | Logs structured warning; server config still loads for deterministic fallback mode |
| **EC-0.2** | `top_k: 0`, `top_k: 100`, `min_rating: -1`, `min_rating: 6.5` | Zod schema rejects with field-level validation error |
| **EC-0.3** | `preferences` string of 10,000 characters | Zod schema rejects (`> 500` chars) |
| **EC-0.4** | `location: "   "`, `cuisines: ["", "  "]` | Trimmed and empty tokens stripped cleanly |

---

## 4. Sign-Off Checklist

- [x] Target personas (`P1`–`P5`) reviewed and documented
- [x] `backend/` and `frontend/` compile with `tsc --noEmit` and pass `eslint` (`0` errors)
- [x] Separate `backend/` and `frontend/` git repos, CI workflows, `.env.example`, and `.gitignore` files verified
- [x] `tests/schemas.test.ts` passes all positive and negative test cases
