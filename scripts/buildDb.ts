/**
 * ETL Step 0 — CLI entry point for `npm run build:db`.
 * Triggers offline Hugging Face CSV ingestion into the local SQLite database.
 */
import { loadConfig, resolveBackendPath } from "../src/config.js";
import { ingestDataset } from "../src/etl/ingest.js";

/** [1] Load config, run dataset ingestion, and print raw vs. deduplicated row counts. */
async function main(): Promise<void> {
  const startedAt = Date.now();
  const forceDownload = process.argv.includes("--force");
  const config = loadConfig(process.env, { warn: () => undefined });

  const dbPath = resolveBackendPath(config.dbPath);
  const cacheDir = resolveBackendPath(config.hfCacheDir);

  console.log(`[build:db] Starting ingestion (forceDownload=${forceDownload})...`);
  const result = await ingestDataset({
    dbPath,
    cacheDir,
    forceDownload,
  });

  const elapsedMs = Date.now() - startedAt;
  console.log(
    `[build:db] Complete in ${elapsedMs}ms | raw=${result.rawRowCount} | deduplicated=${result.deduplicatedRowCount} | cached=${result.usedCache} | version=${result.datasetVersion} | db=${result.dbPath}`,
  );
}

main().catch((error: unknown) => {
  console.error("[build:db] Failed:", error);
  process.exit(1);
});
