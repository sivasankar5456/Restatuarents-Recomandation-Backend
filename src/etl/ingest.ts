/**
 * ETL Step 1 — Fetch & cache the Zomato CSV from Hugging Face, then stream into SQLite.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parse } from "csv-parse";
import { initializeSchema, openDatabase, replaceCatalog } from "../db/schema.js";
import { deduplicateRestaurants, type RawZomatoRow } from "./deduplicator.js";

export const ZOMATO_DATASET_URL =
  "https://huggingface.co/datasets/ManikaSaini/zomato-restaurant-recommendation/resolve/main/zomato.csv";

export interface IngestOptions {
  dbPath: string;
  cacheDir: string;
  datasetUrl?: string;
  forceDownload?: boolean;
  csvPath?: string;
}

export interface IngestResult {
  dbPath: string;
  csvPath: string;
  rawRowCount: number;
  deduplicatedRowCount: number;
  datasetVersion: string;
  usedCache: boolean;
}

/** [1] Return cached `data/cache/zomato.csv` if present, or download it from Hugging Face. */
async function ensureDatasetCsv(options: {
  cacheDir: string;
  datasetUrl: string;
  forceDownload: boolean;
}): Promise<{ csvPath: string; usedCache: boolean }> {
  fs.mkdirSync(options.cacheDir, { recursive: true });
  const cachedCsvPath = path.join(options.cacheDir, "zomato.csv");

  if (!options.forceDownload && fs.existsSync(cachedCsvPath)) {
    const stat = fs.statSync(cachedCsvPath);
    if (stat.size > 0) {
      return { csvPath: cachedCsvPath, usedCache: true };
    }
  }

  const tmpCsvPath = `${cachedCsvPath}.tmp`;
  if (fs.existsSync(tmpCsvPath)) {
    fs.unlinkSync(tmpCsvPath);
  }

  const response = await fetch(options.datasetUrl, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to download dataset from ${options.datasetUrl}: HTTP ${response.status} ${response.statusText}`,
    );
  }

  try {
    const bodyStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    await pipeline(bodyStream, fs.createWriteStream(tmpCsvPath));
    fs.renameSync(tmpCsvPath, cachedCsvPath);
    return { csvPath: cachedCsvPath, usedCache: false };
  } catch (error) {
    if (fs.existsSync(tmpCsvPath)) {
      fs.unlinkSync(tmpCsvPath);
    }
    throw error;
  }
}

/** [2] Stream-parse the CSV file into raw Zomato row objects using `csv-parse`. */
async function readCsvRows(csvPath: string): Promise<RawZomatoRow[]> {
  const rows: RawZomatoRow[] = [];
  const parser = fs.createReadStream(csvPath, { encoding: "utf8" }).pipe(
    parse({
      columns: true,
      bom: true,
      skip_empty_lines: true,
      relax_quotes: true,
      relax_column_count: true,
    }),
  );

  for await (const record of parser) {
    rows.push(record as RawZomatoRow);
  }
  return rows;
}

/** [3] Compute a short SHA-256 checksum prefix to version the ingested dataset. */
async function computeFileChecksumPrefix(filePath: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex").slice(0, 12);
}

/**
 * [4] Downloads (or reads cached) Zomato CSV, cleans and deduplicates rows,
 * and atomically writes the SQLite + FTS5 catalog database.
 */
export async function ingestDataset(options: IngestOptions): Promise<IngestResult> {
  const dbPath = path.resolve(options.dbPath);
  const cacheDir = path.resolve(options.cacheDir);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  let csvPath: string;
  let usedCache = false;

  if (options.csvPath) {
    csvPath = path.resolve(options.csvPath);
    usedCache = true;
  } else {
    const ensured = await ensureDatasetCsv({
      cacheDir,
      datasetUrl: options.datasetUrl ?? ZOMATO_DATASET_URL,
      forceDownload: options.forceDownload ?? false,
    });
    csvPath = ensured.csvPath;
    usedCache = ensured.usedCache;
  }

  const rawRows = await readCsvRows(csvPath);
  const { records, rawCount } = deduplicateRestaurants(rawRows);
  const datasetVersion = `hf-zomato-${await computeFileChecksumPrefix(csvPath)}`;

  // Build inside a temp DB in DELETE journal mode so atomic rename has no WAL sidecars
  const tmpDbPath = `${dbPath}.tmp`;
  if (fs.existsSync(tmpDbPath)) {
    fs.unlinkSync(tmpDbPath);
  }

  const db = openDatabase(tmpDbPath, { wal: false });
  try {
    initializeSchema(db);
    replaceCatalog(db, records, {
      datasetVersion,
      rawRowCount: rawCount,
      deduplicatedRowCount: records.length,
      ingestedAt: new Date().toISOString(),
    });
  } catch (error) {
    db.close();
    if (fs.existsSync(tmpDbPath)) {
      fs.unlinkSync(tmpDbPath);
    }
    throw error;
  }
  db.close();

  // Remove stale WAL/SHM sidecars if re-building an existing WAL database
  fs.rmSync(`${dbPath}-wal`, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  fs.renameSync(tmpDbPath, dbPath);

  return {
    dbPath,
    csvPath,
    rawRowCount: rawCount,
    deduplicatedRowCount: records.length,
    datasetVersion,
    usedCache,
  };
}
