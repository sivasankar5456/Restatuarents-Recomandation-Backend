# Phase 5 Evaluation: Frontend Web UI (React + Vite + TypeScript)

**Reference:** [implementation-plan.md](../implementation-plan.md#phase-5-frontend-web-ui-react--vite--typescript) | **Edge Cases:** [edgecase.md](../edgecase.md#5-phase-5-frontend-web-ui)

---

## 1. Evaluation Criteria

- **Dynamic Filter Population (`PreferenceForm`):** Location autocomplete and cuisine multi-select load directly from `GET /api/v1/metadata`.
- **Required Output Completeness (`RecommendationCard`, `SummaryBanner`):**
  - Displays **Restaurant Name**, **Cuisine**, **Rating** (+ votes & location), **Estimated Cost** (for two), **AI-Generated Explanation**, service badges (`Online Order`, `Book Table`), and `dish_liked`.
  - Shows AI overview summary and constraint-relaxation or unsupported-location banners when present.
- **Resilience & UX States:** Clean loading indicator, empty state, API error retry state, and request cancellation (`AbortController`) on rapid re-submissions.
- **Responsive Design:** Clean layout on desktop (`1280px`) and mobile (`375px`) with zero horizontal scroll or broken card grids.

---

## 2. Verification Checks & Pass Gates

| Check | Command / Method | Pass Threshold |
| :--- | :--- | :--- |
| Production build & typecheck | `cd frontend && npm run build` | Exit code `0`, 0 TS/Vite errors |
| Strict match UI walkthrough | Submit Koramangala + Medium + Italian + `>= 4.0` | Cards render all required fields, 0 console errors |
| Relaxed & unsupported UI states | Submit sparse query and `"Delhi"` query | Relaxation banner / unsupported-location guidance renders cleanly |
| Rapid double-submit test | Submit twice quickly with different filters | Only latest response renders (`AbortController` cancels first) |
| Mobile & desktop viewport check | Inspect in browser devtools (`375px` & `1280px`) | Zero horizontal overflow, readable cards |

---

## 3. Edge-Case Verification Matrix

| Edge Case ID | Test Scenario | Expected Result |
| :--- | :--- | :--- |
| **EC-5.1** | Rapid consecutive clicks on submit | Previous `fetch` aborted; no stale UI overwrite |
| **EC-5.2** | `dish_liked: []`, `rating: null`, `address: null` | `"New"` badge shown; no `"null"`/`"undefined"` strings in DOM |
| **EC-5.3** | 10+ cuisines or very long venue name | Truncates/wraps gracefully without breaking card layout |
| **EC-5.4** | Backend offline (`ECONNREFUSED`) or `503` | Clear error alert with retry option |

---

## 4. Sign-Off Checklist

- [x] `cd frontend && npm run build` succeeds with 0 errors
- [x] All UI states (loading, strict, relaxed, unsupported city, empty, error) manually verified
- [x] Responsive layout verified on mobile and desktop viewports
