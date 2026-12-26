# AI-Powered Restaurant Recommendation Backend

Node.js + TypeScript backend for grounded restaurant discovery over Zomato Bengaluru listings (`ManikaSaini/zomato-restaurant-recommendation`), combining deterministic SQLite + FTS5 filtering, a 4-level constraint relaxation cascade, and Groq LLM ranking & explanations.

---

## Documentation

- [Problem Statement](./docs/problemStatment.md)
- [System Architecture](./docs/architecture.md) & [Diagram](./docs/architecture-diagram.svg)
- [Implementation Plan](./docs/implementation-plan.md)
- [Edge Cases](./docs/edgecase.md)
- [Phase-Wise Evaluations](./docs/eval/README.md)

---

## Prerequisites

- **Node.js 22+** (Node 24 LTS recommended; required by `better-sqlite3@^13.2.0`)
- **Groq API Key** (free tier or paid tier from [console.groq.com](https://console.groq.com); if omitted, the server runs in deterministic fallback mode)

---

## Local Setup

1. **Install dependencies:**
   ```sh
   npm install
   ```

2. **Configure environment variables:**
   ```sh
   cp .env.example .env
   ```
   Edit `.env` and set your Groq key:
   ```env
   LLM_API_KEY=your_groq_api_key_here
   GROQ_BASE_URL=https://api.groq.com
   GROQ_MODEL=openai/gpt-oss-120b
   PORT=3000
   ```

3. **Ingest dataset & build SQLite catalog (`./data/restaurants.db`):**
   ```sh
   npm run build:db
   ```
   *(Downloads `zomato.csv` from Hugging Face into `./data/cache/zomato.csv`, deduplicates ~51.7k rows into ~12.5k canonical records, and builds the FTS5 index.)*

4. **Start the API server:**
   ```sh
   npm run dev        # development with watch mode
   # or production build & start:
   npm run build && npm start
   ```

---

## CLI Usage

Run recommendations directly in-process (no HTTP server required) or against a running API:

```sh
# In-process mode
npm run cli -- --location Koramangala --budget medium --cuisine Italian --prefs "family-friendly" --top-k 3

# HTTP API mode
npm run cli -- --api-url http://localhost:3000 --location Indiranagar --budget low --cuisine "South Indian" --online-order
```

---

## HTTP API Endpoints

- `GET /health` — Service & SQLite catalog readiness (`ok` / `degraded`, `restaurant_count`, `dataset_version`)
- `GET /metrics` — In-memory telemetry (request counts, cache hit rate, relaxation/fallback counts, token totals, average stage latencies)
- `GET /api/v1/metadata` — Sorted Bengaluru `locations`, `city_zones`, `cuisines`, and `budget_tiers`
- `POST /api/v1/recommendations` — Ranked, grounded recommendations

Example request:
```sh
curl -X POST http://localhost:3000/api/v1/recommendations \
  -H "Content-Type: application/json" \
  -d '{
    "location": "Koramangala",
    "budget": "medium",
    "cuisines": ["Italian"],
    "min_rating": 4.0,
    "preferences": "family-friendly, table booking",
    "top_k": 5
  }'
```

---

## Testing & Quality Checks

```sh
npm run lint
npm run format:check
npm run typecheck
npm run build
npm test
npm audit --audit-level=high
```

CI workflow: [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) runs all checks offline on PRs/pushes with `LLM_API_KEY=""`.

---

## Deploying to Render (Web Service)

1. Push the `Restatuarents-Recomandation-Backend` repository to GitHub/GitLab and create a **New Web Service** on Render.
2. Configure:
   - **Environment:** `Node`
   - **Build Command:** `npm ci && npm run build && npm run build:db`
   - **Start Command:** `npm start`
3. Set Environment Variables in Render:
   - `NODE_ENV=production`
   - `LLM_API_KEY=<your_groq_api_key>`
   - `GROQ_BASE_URL=https://api.groq.com`
   - `GROQ_MODEL=openai/gpt-oss-120b`
   - `CORS_ORIGIN=<https://your-frontend-site.onrender.com>`
4. Verify `/health` returns `{"status":"ok","restaurant_count":12492,...}`.
