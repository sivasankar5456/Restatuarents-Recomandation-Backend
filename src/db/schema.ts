/**
 * ETL Step 4 & DB Setup — Open SQLite, create tables/indexes/FTS5, and batch-insert catalog.
 */
import Database from "better-sqlite3";
import type { RestaurantRecord } from "../models/schemas.js";

export interface IngestionMetadata {
  datasetVersion: string;
  rawRowCount: number;
  deduplicatedRowCount: number;
  ingestedAt: string;
}

/**
 * [1] Opens a SQLite connection configured for fast reads and safe concurrent access.
 */
export function openDatabase(
  dbPath: string,
  options: { readonly?: boolean; wal?: boolean } = {},
): Database.Database {
  const db = new Database(dbPath, { readonly: options.readonly ?? false });
  if (!options.readonly && options.wal !== false) {
    db.pragma("journal_mode = WAL");
  }
  db.pragma("synchronous = NORMAL");
  return db;
}

/**
 * [2] Creates canonical restaurant tables, B-tree indexes, FTS5 virtual table, and metadata table.
 */
export function initializeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      location TEXT NOT NULL,
      city_zone TEXT,
      address TEXT,
      url TEXT,
      phone TEXT,
      cuisines TEXT NOT NULL,
      rest_types TEXT,
      listed_types TEXT,
      rating REAL,
      is_new INTEGER DEFAULT 0,
      votes INTEGER DEFAULT 0,
      cost_for_two INTEGER,
      budget_tier TEXT,
      online_order INTEGER DEFAULT 0,
      book_table INTEGER DEFAULT 0,
      dish_liked TEXT,
      review_highlights TEXT,
      quality_score REAL DEFAULT 0.0
    );

    CREATE INDEX IF NOT EXISTS idx_restaurants_location ON restaurants(location);
    CREATE INDEX IF NOT EXISTS idx_restaurants_city_zone ON restaurants(city_zone);
    CREATE INDEX IF NOT EXISTS idx_restaurants_budget ON restaurants(budget_tier, cost_for_two);
    CREATE INDEX IF NOT EXISTS idx_restaurants_rating ON restaurants(rating, votes);

    CREATE VIRTUAL TABLE IF NOT EXISTS restaurants_fts USING fts5(
      id UNINDEXED,
      name,
      location,
      cuisines,
      rest_types,
      dish_liked,
      review_highlights,
      content='restaurants',
      content_rowid='rowid'
    );

    CREATE TABLE IF NOT EXISTS ingestion_metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

/**
 * [3] Replaces catalog contents in a single transaction and rebuilds the FTS5 index.
 */
export function replaceCatalog(
  db: Database.Database,
  records: readonly RestaurantRecord[],
  metadata: IngestionMetadata,
): void {
  const insertRestaurant = db.prepare(`
    INSERT INTO restaurants (
      id, name, location, city_zone, address, url, phone,
      cuisines, rest_types, listed_types, rating, is_new, votes,
      cost_for_two, budget_tier, online_order, book_table,
      dish_liked, review_highlights, quality_score
    ) VALUES (
      @id, @name, @location, @city_zone, @address, @url, @phone,
      @cuisines, @rest_types, @listed_types, @rating, @is_new, @votes,
      @cost_for_two, @budget_tier, @online_order, @book_table,
      @dish_liked, @review_highlights, @quality_score
    )
  `);

  const upsertMeta = db.prepare(`
    INSERT INTO ingestion_metadata (key, value)
    VALUES (@key, @value)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  const runTransaction = db.transaction(() => {
    db.exec("DELETE FROM restaurants;");

    for (const record of records) {
      insertRestaurant.run({
        id: record.id,
        name: record.name,
        location: record.location,
        city_zone: record.city_zone,
        address: record.address,
        url: record.url,
        phone: record.phone,
        cuisines: JSON.stringify(record.cuisines),
        rest_types: JSON.stringify(record.rest_types),
        listed_types: JSON.stringify(record.listed_types),
        rating: record.rating,
        is_new: record.is_new ? 1 : 0,
        votes: record.votes,
        cost_for_two: record.cost_for_two,
        budget_tier: record.budget_tier,
        online_order: record.online_order ? 1 : 0,
        book_table: record.book_table ? 1 : 0,
        dish_liked: JSON.stringify(record.dish_liked),
        review_highlights: record.review_highlights,
        quality_score: record.quality_score,
      });
    }

    db.exec("INSERT INTO restaurants_fts(restaurants_fts) VALUES('rebuild');");

    upsertMeta.run({ key: "dataset_version", value: metadata.datasetVersion });
    upsertMeta.run({ key: "raw_row_count", value: String(metadata.rawRowCount) });
    upsertMeta.run({
      key: "deduplicated_row_count",
      value: String(metadata.deduplicatedRowCount),
    });
    upsertMeta.run({ key: "ingested_at", value: metadata.ingestedAt });
  });

  runTransaction();
}
