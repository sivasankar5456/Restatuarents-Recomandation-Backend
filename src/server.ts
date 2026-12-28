/**
 * Server Step 1 (Entry) — Open SQLite read-only, create services, start HTTP server, handle shutdown.
 */
import fs from "node:fs";
import type Database from "better-sqlite3";
import { createApp } from "./app.js";
import { loadConfig, resolveBackendPath } from "./config.js";
import { RestaurantRepository } from "./db/repository.js";
import { openDatabase } from "./db/schema.js";
import { RecommenderService } from "./engine/recommender.js";
import { createDefaultLogger, MetricsTracker } from "./engine/telemetry.js";

/** [1] Open SQLite catalog read-only and verify `restaurants` table exists (else degraded mode). */
function initializeCatalogServices(dbPath: string): {
  db: Database.Database | null;
  repository: RestaurantRepository | null;
} {
  if (!fs.existsSync(dbPath)) {
    return { db: null, repository: null };
  }

  const db = openDatabase(dbPath, { readonly: true });
  try {
    const tableRow = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='restaurants'")
      .get() as { name: string } | undefined;

    if (!tableRow) {
      db.close();
      return { db: null, repository: null };
    }

    return { db, repository: new RestaurantRepository(db) };
  } catch {
    db.close();
    return { db: null, repository: null };
  }
}

/** [2] Boot config, logger, metrics, RecommenderService, Express app, and SIGINT/SIGTERM hooks. */
function startServer(): void {
  const config = loadConfig(process.env, { warn: (msg) => console.warn(msg) });
  const logger = createDefaultLogger(config.logLevel);
  const metrics = new MetricsTracker();
  const dbPath = resolveBackendPath(config.dbPath);

  const { db, repository } = initializeCatalogServices(dbPath);
  if (!repository) {
    logger.warn({ dbPath }, "catalog_db_not_found_starting_degraded_mode_run_npm_run_build_db");
  }

  const recommender = repository
    ? new RecommenderService({ repository, config, logger, metrics })
    : null;

  const app = createApp({
    getRepository: () => repository,
    getRecommender: () => recommender,
    getMetrics: () => metrics,
    corsOrigin: config.corsOrigin,
    logger,
  });

  const server = app.listen(config.port, () => {
    logger.info(
      {
        port: config.port,
        dbReady: Boolean(repository),
        llmConfigured: config.llmConfigured,
        llmModel: config.llmModel,
      },
      "server_listening",
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "server_shutting_down");

    const forceTimer = setTimeout(() => {
      logger.warn("server_shutdown_timeout_forcing_exit");
      db?.close();
      process.exit(1);
    }, 5000);
    forceTimer.unref();

    server.close(() => {
      clearTimeout(forceTimer);
      db?.close();
      logger.info("server_closed");
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startServer();
