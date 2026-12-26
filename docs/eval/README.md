# Phase-Wise Evaluation Suite (`docs/eval/`)

This folder contains individual evaluation specifications and pass/fail gates for each phase (**Phase 0 – Phase 7**) of [implementation-plan.md](../implementation-plan.md), cross-referenced with [edgecase.md](../edgecase.md) and [architecture.md](../architecture.md).

## Gate Policy

A phase is marked **Done** only when **all** automated checks, edge-case verifications, and sign-off criteria in its phase eval file pass without skipped or relaxed assertions.

## Phase Evaluation Index

| Phase | Evaluation File | Focus Area |
| :--- | :--- | :--- |
| **Phase 0** | [phase-0.md](./phase-0.md) | Foundation, Personas (`P1`–`P5`), Scaffolding, CI Baseline & Contracts |
| **Phase 1** | [phase-1.md](./phase-1.md) | Data Ingestion, Cleaning & SQLite/FTS5 Catalog |
| **Phase 2** | [phase-2.md](./phase-2.md) | Filtering, Relaxation Cascade & Pre-Scoring |
| **Phase 3** | [phase-3.md](./phase-3.md) | LLM Recommendation Engine, Grounding & Fallback |
| **Phase 4** | [phase-4.md](./phase-4.md) | HTTP REST API & CLI UI |
| **Phase 5** | [phase-5.md](./phase-5.md) | Frontend Web UI (React + Vite + TypeScript) |
| **Phase 6** | [phase-6.md](./phase-6.md) | Security Hardening, Observability & Full CI Pipeline |
| **Phase 7** | [phase-7.md](./phase-7.md) | Persona-Driven E2E QA (`P1`–`P5`), Golden Queries & Documentation |
