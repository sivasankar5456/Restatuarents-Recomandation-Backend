# Phase 6 Evaluation: Security Hardening, Observability & Full CI Pipeline

**Reference:** [implementation-plan.md](../implementation-plan.md#phase-6-security-hardening-observability--full-ci-pipeline) | **Edge Cases:** [edgecase.md](../edgecase.md#6-phase-6-security-hardening-observability--ci-edge-cases)

---

## 1. Evaluation Criteria

- **HTTP & Abuse Hardening:**
  - `helmet` security headers, explicit `CORS_ORIGIN` policy, and `16kb` request body limit are enforced.
  - Per-IP rate limiting protects `POST /api/v1/recommendations` (`429 Too Many Requests` + `Retry-After`).
  - Error middleware strips stack traces and SQL/provider internals from client responses.
  - `SIGINT` / `SIGTERM` triggers clean graceful shutdown (drains HTTP requests, closes SQLite).
- **Observability & Secret Redaction:**
  - Every request carries a `requestId` (`x-request-id` header or generated UUID) across all `pino` log lines.
  - Sensitive fields (`authorization`, `apiKey`, `LLM_API_KEY`) are redacted in logs.
  - Stage latency (`db_ms`, `prescore_ms`, `llm_ms`, `total_ms`), LLM token usage, relaxation count, cache hits, and fallback rate are emitted cleanly.
- **Offline-Safe CI Pipelines (`backend/.github/workflows/ci.yml` & `frontend/.github/workflows/ci.yml`):**
  - Runs lint, typecheck, full `vitest` suite (using seeded fixture DB + mocked `LLMClient`), frontend build, and dependency audit with zero live API keys or network dependencies.

---

## 2. Verification Checks & Pass Gates

| Check | Command / Method | Pass Threshold |
| :--- | :--- | :--- |
| Hardening & middleware tests | `cd backend && npx vitest run tests/hardening.test.ts` | 100% pass (rate limit, `413` payload cap, CORS, header checks) |
| Secret redaction & log schema test | Trigger error with mock secret in test; inspect `pino` stream | Secret masked (`[Redacted]`); `requestId` and stage timings present |
| Graceful shutdown check | Send `SIGTERM` to running Node server | Exits cleanly (`0`) after closing HTTP server & DB |
| Offline CI simulation | Run full CI steps locally with `LLM_API_KEY=""` | Lint, `tsc`, all `vitest` tests, and `frontend` build pass |
| Dependency audit | `cd backend && npm audit --audit-level=high` | `0` unresolved high/critical vulnerabilities (or documented mitigation) |

---

## 3. Edge-Case Verification Matrix

| Edge Case ID | Test Scenario | Expected Result |
| :--- | :--- | :--- |
| **EC-6.1** | Burst requests exceeding rate limit | Returns `429` with `Retry-After` without calling `LLMClient` |
| **EC-6.2** | 2 MB request body or disallowed `Origin` | Returns `413` / CORS rejection |
| **EC-6.3** | Error log containing `apiKey` or `Authorization` | Masked by `pino` redaction |
| **EC-6.4** | Request missing `x-request-id` + internal error | UUID generated for logs; client receives safe generic error JSON |
| **EC-6.5** | CI test run without network or live LLM key | 100% of suite passes via fixture DB + mocked `LLMClient` |
| **EC-6.6** | `SIGTERM` while server is active | Clean connection drain and DB close |

---

## 4. Sign-Off Checklist

- [x] `tests/hardening.test.ts` passes (`429`, `413`, CORS, redaction, `x-request-id`)
- [x] Graceful shutdown verified on `SIGTERM`
- [x] `backend/.github/workflows/ci.yml` and `frontend/.github/workflows/ci.yml` pass end-to-end without external API keys
