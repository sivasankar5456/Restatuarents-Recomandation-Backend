# Problem Statement: AI-Powered Restaurant Recommendation System (Zomato Use Case)

## 1. Project Context & Overview

This project builds an **AI-powered restaurant recommendation application** inspired by Zomato. Rather than relying solely on rigid keyword filters or ungrounded generative AI responses, the application combines **structured restaurant data** with a **Large Language Model (LLM)** to deliver personalized, accurate, and human-like dining recommendations.

### Why This Problem Matters
- **Limitations of traditional search:** Standard filter-based restaurant listings force users to manually compare dozens of options and struggle with nuanced, qualitative preferences (e.g., *"budget-friendly Italian place with quick service for a family dinner"*).
- **Limitations of pure LLMs:** Asking an LLM directly for restaurant recommendations without real-time/dataset grounding leads to hallucinated venues, outdated pricing, and inaccurate ratings.
- **Our hybrid solution:** Ground the LLM in a real-world Zomato dataset via deterministic filtering and structured context injection, allowing the model to reason over verified candidates, rank them by overall fit, and explain its choices clearly.

---

## 2. Core Objectives

Design and implement an end-to-end application that:
1. **Captures user preferences** across structured criteria (location, budget, cuisine, minimum rating) and qualitative preferences (e.g., family-friendly, quick service, ambiance, dietary/service needs).
2. **Ingests and preprocesses a real-world dataset** of Zomato restaurant listings into clean, queryable records.
3. **Combines filtering with LLM reasoning** to rank matching restaurants and generate personalized, human-like explanations grounded in actual data.
4. **Presents clear, actionable results** in a user-friendly interface.

---

## 3. Dataset Context

- **Source:** Hugging Face — [`ManikaSaini/zomato-restaurant-recommendation`](https://huggingface.co/datasets/ManikaSaini/zomato-restaurant-recommendation) (~51,700+ rows, 17 columns based on Zomato Bengaluru restaurant listings).
- **Primary Fields:**
  - **Identity & Contact:** `name`, `url`, `address`, `phone`
  - **Geography:** `location` (neighborhood/locality), `listed_in(city)` (city zone grouping)
  - **Dining Profile:** `cuisines`, `rest_type` (e.g., Casual Dining, Café, Quick Bites, Delivery), `listed_in(type)` (e.g., Buffet, Dine-out, Cafes), `online_order`, `book_table`
  - **Ratings & Cost:** `rate` (rating out of 5, e.g., `4.1/5`), `votes`, `approx_cost(for two people)`
  - **Qualitative Signals:** `dish_liked`, `reviews_list`, `menu_item`

### Data Considerations & Challenges
- **Geographic scope:** While general user preference examples mention cities like Delhi or Bangalore, the Hugging Face dataset primarily contains **Bengaluru** neighborhoods and city zones (`location`, `listed_in(city)`). Filtering and UI location selectors should reflect the actual locations present in the dataset and handle out-of-dataset locations gracefully.
- **Data cleaning required:**
  - `rate` contains string formats like `"4.1/5"`, `"NEW"`, `"-"`, or missing values.
  - `approx_cost(for two people)` is formatted as comma-separated strings (e.g., `"1,200"`) and needs numeric normalization.
  - Restaurants can appear multiple times across different `listed_in(type)` or `listed_in(city)` entries, requiring a clear deduplication/aggregation strategy.
  - `reviews_list` and `menu_item` can be verbose and should be trimmed/summarized before passing into LLM prompts to stay within token budgets.

---

## 4. System Workflow

### 4.1 Data Ingestion & Preprocessing
- Load the Zomato dataset from Hugging Face.
- Clean, normalize, and extract relevant fields (`name`, `location`, `cuisines`, `approx_cost(for two people)`, `rate`, `votes`, `rest_type`, `online_order`, `book_table`, `dish_liked`, `reviews_list`, etc.).
- Deduplicate records and prepare an indexed/in-memory or database-backed representation for fast filtering.

### 4.2 User Input Collection
Collect user preferences through the interface:
- **Location:** Neighborhood/area or city (e.g., Indiranagar, Koramangala, Bangalore; handle broader city names gracefully).
- **Budget:** Tiered budget (`low`, `medium`, `high`) mapped to clear `approx_cost(for two people)` ranges.
- **Cuisine:** Preferred cuisine(s) (e.g., Italian, Chinese, North Indian).
- **Minimum Rating:** Numeric rating floor (e.g., `>= 4.0`).
- **Additional Preferences:** Free-text or tag-based preferences (e.g., family-friendly, quick service, romantic, online ordering, table booking, popular dishes).

### 4.3 Integration Layer (Retrieval & Prompt Construction)
- **Structured filtering:** Narrow the dataset using hard/semi-hard filters (location, budget range, cuisine match, minimum rating) and rank/pre-select a manageable candidate set (e.g., top N by rating/votes) so the prompt stays focused and within context limits.
- **Fallback handling:** If strict filters return too few or zero results, apply controlled constraint relaxation (or clearly notify the user) rather than letting the LLM invent options.
- **Prompt engineering:** Format the candidate restaurants as structured context and instruct the LLM to evaluate, rank, and explain them based strictly on the provided attributes and review/dish signals.

### 4.4 Recommendation Engine (LLM)
Leverage the LLM to:
- **Rank** the filtered restaurants according to both structured fit and qualitative preferences.
- **Explain** clearly *why* each recommended restaurant fits the user's request (referencing cuisine, cost, rating, dining type, popular dishes, or review highlights).
- **Optionally summarize** trade-offs across the top choices (e.g., best overall value vs. highest rated vs. fastest/casual option).

### 4.5 Output Display
Present the top recommendations in a clean, scannable format containing:
- **Restaurant Name**
- **Cuisine**
- **Rating** (alongside location / vote count where helpful)
- **Estimated Cost** (approximate cost for two)
- **AI-Generated Explanation** (and optional summary of choices)

---

## 5. Technical Stack Preferences

- **Backend Runtime:** **Node.js** (TypeScript recommended, using Express or Fastify) for the API server, dataset ingestion/ETL scripts, filtering layer, and LLM orchestration.
- **Database / Storage:** Local embedded store (e.g., SQLite with FTS5 via `better-sqlite3`) for fast structured filtering and full-text search.
- **Frontend:** Web UI (e.g., React + Vite) consuming the Node.js REST API.

---

## 6. Key Guardrails & Success Criteria

- **Strict Grounding (No Hallucinations):** Every recommended restaurant, rating, cuisine, and estimated cost must come directly from the ingested dataset.
- **Personalization Quality:** Explanations should connect specific restaurant attributes (e.g., `rest_type`, `dish_liked`, `approx_cost`, review sentiment) directly to the user's stated preferences.
- **Clarity & Responsiveness:** Users can easily input preferences, understand why results were chosen, and get fast, well-formatted responses.

