import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/schema.js";
import {
  buildCanonicalRestaurantId,
  computeBayesianQualityScore,
  deduplicateRestaurants,
} from "../src/etl/deduplicator.js";
import { ingestDataset } from "../src/etl/ingest.js";

describe("ETL deduplicator", () => {
  it("merges duplicate listings across listed_in(type) while keeping distinct chain branches separate (EC-1.5, EC-1.6)", () => {
    const { records, rawCount } = deduplicateRestaurants([
      {
        name: "Truffles",
        address: "93/A, 5th Block, Koramangala, Bangalore",
        location: "Koramangala 5th Block",
        "listed_in(city)": "Koramangala",
        "listed_in(type)": "Dine-out",
        cuisines: "American, Burger",
        rest_type: "Cafe",
        dish_liked: "Burgers",
        rate: "4.6/5",
        votes: "1200",
        "approx_cost(for two people)": "900",
        online_order: "No",
        book_table: "No",
        reviews_list: "[('Rated 5.0', 'RATED\\n  Awesome burgers and quick bites.')]",
      },
      {
        name: "Truffles",
        address: "93/A, 5th Block, Koramangala, Bangalore",
        location: "Koramangala 5th Block",
        "listed_in(city)": "BTM",
        "listed_in(type)": "Delivery",
        cuisines: "Cafe, Desserts",
        rest_type: "Casual Dining",
        dish_liked: "Ferrero Rocher Shake",
        rate: "4.7/5",
        votes: "1450",
        "approx_cost(for two people)": "900",
        online_order: "Yes",
        book_table: "No",
      },
      {
        name: "Truffles",
        address: "100 Feet Road, Indiranagar, Bangalore",
        location: "Indiranagar",
        "listed_in(city)": "Indiranagar",
        "listed_in(type)": "Dine-out",
        cuisines: "American, Burger",
        rate: "4.5/5",
        votes: "900",
        "approx_cost(for two people)": "900",
        online_order: "Yes",
        book_table: "No",
      },
    ]);

    expect(rawCount).toBe(3);
    expect(records).toHaveLength(2);

    const koramangala = records.find((r) => r.location === "Koramangala 5th Block");
    const indiranagar = records.find((r) => r.location === "Indiranagar");

    expect(koramangala).toBeDefined();
    expect(indiranagar).toBeDefined();
    expect(koramangala!.id).not.toBe(indiranagar!.id);
    expect(koramangala!.rating).toBe(4.7);
    expect(koramangala!.votes).toBe(1450);
    expect(koramangala!.online_order).toBe(true);
    expect(koramangala!.cuisines).toEqual(["American", "Burger", "Cafe", "Desserts"]);
    expect(koramangala!.listed_types).toEqual(["Dine-out", "Delivery"]);
    expect(koramangala!.dish_liked).toEqual(["Burgers", "Ferrero Rocher Shake"]);
  });

  it("falls back to name + location when address is missing (EC-1.7)", () => {
    const idWithMissingAddress = buildCanonicalRestaurantId("Cafe Test", null, "Indiranagar");
    const idSameLoc = buildCanonicalRestaurantId("Cafe Test", "", "indiranagar");
    const idOtherLoc = buildCanonicalRestaurantId("Cafe Test", null, "Koramangala");

    expect(idWithMissingAddress).toBe(idSameLoc);
    expect(idWithMissingAddress).not.toBe(idOtherLoc);
  });

  it("penalizes tiny-vote outliers via Bayesian quality score", () => {
    const highVotes = computeBayesianQualityScore(4.5, 2000, 3.8);
    const tinyVotes = computeBayesianQualityScore(4.9, 2, 3.8);
    const unrated = computeBayesianQualityScore(null, 0, 3.8);

    expect(highVotes).toBeGreaterThan(tinyVotes);
    expect(unrated).toBe(0);
  });
});

describe("SQLite ingestion & FTS5", () => {
  it("ingests a fixture CSV atomically into SQLite with FTS5 and is idempotent (EC-1.8)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zomato-etl-test-"));
    const csvPath = path.join(tmpDir, "fixture.csv");
    const dbPath = path.join(tmpDir, "restaurants.db");
    const cacheDir = path.join(tmpDir, "cache");

    fs.writeFileSync(
      csvPath,
      [
        "url,address,name,online_order,book_table,rate,votes,phone,location,rest_type,dish_liked,cuisines,approx_cost(for two people),reviews_list,menu_item,listed_in(type),listed_in(city)",
        '"https://www.zomato.com/bangalore/a","12 MG Road","Meghana Foods",Yes,No,4.5/5,4200,080111,Residency Road,Casual Dining,"Chicken Biryani, Chilli Chicken","Biryani, Andhra",600,"[(\'Rated 5.0\', \'RATED\\n  Best biryani in town.\')]",[],Dine-out,Brigade Road',
        '"https://www.zomato.com/bangalore/a","12 MG Road","Meghana Foods",Yes,No,4.5/5,4200,080111,Residency Road,Casual Dining,"Chicken Biryani","Biryani, Andhra",600,"[]",[],Delivery,MG Road',
        '"https://www.zomato.com/bangalore/b","44 100ft Rd","New Spot",No,No,NEW,0,080222,Indiranagar,Quick Bites,"Dosa","South Indian",250,"[]",[],Dine-out,Indiranagar',
      ].join("\n"),
      "utf8",
    );

    const first = await ingestDataset({ dbPath, cacheDir, csvPath });
    const second = await ingestDataset({ dbPath, cacheDir, csvPath });

    expect(first.rawRowCount).toBe(3);
    expect(first.deduplicatedRowCount).toBe(2);
    expect(second.deduplicatedRowCount).toBe(2);

    const db = openDatabase(dbPath, { readonly: true });
    try {
      const countRow = db.prepare("SELECT COUNT(*) as cnt FROM restaurants").get() as {
        cnt: number;
      };
      expect(countRow.cnt).toBe(2);

      const ftsRows = db
        .prepare("SELECT id, name FROM restaurants_fts WHERE restaurants_fts MATCH 'biryani'")
        .all() as Array<{ id: string; name: string }>;
      expect(ftsRows).toHaveLength(1);
      expect(ftsRows[0]?.name).toBe("Meghana Foods");
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
