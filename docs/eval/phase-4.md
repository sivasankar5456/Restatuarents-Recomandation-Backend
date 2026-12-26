# Phase 4 Evaluation: HTTP REST API & CLI UI

**Reference:** [implementation-plan.md](../implementation-plan.md#phase-4-http-rest-api--cli-ui) | **Edge Cases:** [edgecase.md](../edgecase.md#4-phase-4-http-api--cli-ui)

---

## 1. Evaluation Criteria

- **HTTP Endpoint Conformance (`routes.ts`, `app.ts`, `server.ts`):**
  - `GET /health` returns service status, `restaurant_count`, and DB readiness.
  - `GET /api/v1/metadata` returns valid locations, city zones, cuisines, and budget tiers.
  - `POST /api/v1/recommendations` validates input with Zod and returns grounded recommendations, `summary`, and `query_metadata`.
- **Error Handling Hygiene:** Invalid payloads return `400 Bad Request` JSON; malformed JSON bodies never leak stack traces; missing/unbuilt DB returns `503 Service Unavailable`.
- **CLI UI Parity (`cli.ts`):** Supports flags (`--location`, `--budget`, `--cuisine`, `--min-rating`, `--prefs`, `--top-k`, `--api-url`), works both in-process and via HTTP API, and formats readable output with clean exit codes.

---

## 2. Verification Checks & Pass Gates

| Check | Command / Method | Pass Threshold |
| :--- | :--- | :--- |
| API contract tests (`supertest`) | `cd backend && npx vitest run tests/api.test.ts` | 100% pass across `/health`, `/metadata`, `/recommendations` |
| Invalid input & malformed JSON tests | `supertest` POST invalid/broken JSON | HTTP `400`, structured JSON error, no stack trace |
| Unbuilt DB startup test | Start app with missing `DB_PATH` | `/health` reports degraded; `/recommendations` returns `503` |
| CLI in-process smoke run | `cd backend && npx tsx src/cli.ts --location Koramangala --budget medium --cuisine Italian` | Exit code `0`; prints ranked grounded restaurants + summary |
| CLI HTTP mode smoke run | Start server, run `cli.ts --api-url http://localhost:3000 ...` | Exit code `0`; output matches API response |

---

## 3. Edge-Case Verification Matrix

| Edge Case ID | Test Scenario | Expected Result |
| :--- | :--- | :--- |
| **EC-4.1** | Broken JSON body or unsupported method | `400` / `405` clean JSON error without stack trace |
| **EC-4.2** | API started before `npm run build:db` | `/health` shows degraded (`restaurant_count: 0`); `/recommendations` returns `503` |
| **EC-4.3** | `cli.ts --min-rating abc` or unreachable `--api-url` | Prints clear error to `stderr`, exits with code `1` |

---

## 4. Sign-Off Checklist

- [x] `tests/api.test.ts` (`supertest`) passes 100%
- [x] Both in-process and HTTP CLI modes verified manually
- [x] Degraded DB (`503`) and malformed JSON (`400`) paths verified
