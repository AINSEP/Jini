import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { sql } from "kysely";
import { expect, test } from "vitest";
import { declareDataModule, type PluginCoreTables } from "@jini-ai/db/data-modules";
import { openSqliteFileKernel } from "@jini-ai/db/kernel/sqlite";

type Facet = { brand: number; count: number };
type Product = { id: number };
type Kernel = ReturnType<typeof openSqliteFileKernel<PluginCoreTables>>;

async function seed(store: Kernel) {
  await store.execute(sql`
    WITH RECURSIVE ids(id) AS (
      VALUES (0) UNION ALL SELECT id + 1 FROM ids WHERE id < 49999
    )
    INSERT INTO p_catalog__products (id, category, brand, price)
    SELECT id, id % 20, (id / 20) % 25, 100 + (id / 500) * 100 FROM ids
  `);
}

function browse(store: Kernel, category: number) {
  return store.query<Product>(sql`
    SELECT id FROM p_catalog__products
    WHERE category = ${category} AND brand = 2 AND price BETWEEN 100 AND 1900
    ORDER BY price, id LIMIT 10
  `);
}

function facets(store: Kernel, category: number) {
  return store.query<Facet>(sql`
    SELECT brand, COUNT(*) AS count FROM p_catalog__products
    WHERE category = ${category} AND price BETWEEN 100 AND 1900
    GROUP BY brand ORDER BY brand
  `);
}

function percentile(samples: number[], fraction: number) {
  return [...samples].sort((a, b) => a - b)[Math.ceil(fraction * samples.length) - 1]!;
}

async function measure(store: Kernel) {
  const samples: number[] = [];
  for (let category = 0; category < 20; category++) {
    // Warm each category before timing both queries together.
    await browse(store, category);
    await facets(store, category);
  }
  for (let index = 0; index < 100; index++) {
    const start = performance.now();
    await browse(store, index % 20);
    await facets(store, index % 20);
    samples.push(performance.now() - start);
  }
  return { p50Ms: percentile(samples, 0.5), p95Ms: percentile(samples, 0.95) };
}

test("SQLite plugin catalog supports faceted browsing over 50,000 products", async () => {
  const directory = mkdtempSync(join(process.cwd(), ".catalog-scale-"));
  const dbPath = join(directory, "catalog.sqlite");
  try {
    await exerciseCatalog(dbPath);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function exerciseCatalog(dbPath: string) {
  const store = openSqliteFileKernel<PluginCoreTables>({ filePath: dbPath, open: (file, options) => new Database(file, options) });
  try {
    expect(await declareDataModule({ db: store, dbPath, decl: {
      pluginId: "catalog",
      pluginTier: "tier-2",
      provenance: { sourceUrl: "builtin://catalog", publisher: "example" },
      tables: [{ name: "products", columns: [
        { name: "id", type: "INTEGER", primaryKey: true },
        { name: "category", type: "INTEGER", notNull: true },
        { name: "brand", type: "INTEGER", notNull: true },
        { name: "price", type: "INTEGER", notNull: true },
      ], indexes: [
        { name: "browse", columns: ["category", "brand", "price", "id"] },
        { name: "facets", columns: ["category", "price", "brand"] },
      ] }],
    } })).toMatchObject({ ok: true, created: ["p_catalog__products"] });
    await seed(store);
    expect(await store.query(sql`SELECT COUNT(*) AS count FROM p_catalog__products`)).toEqual([{ count: 50000 }]);
    expect(await browse(store, 3)).toEqual(Array.from({ length: 10 }, (_, index) => ({ id: 43 + index * 500 })));
    expect(await facets(store, 3)).toEqual(Array.from({ length: 25 }, (_, brand) => ({ brand, count: 19 })));
    // Report timings without imposing a machine-dependent wall-clock assertion on CI.
    console.info("SQLite catalog, warm browse and facets", await measure(store));
  } finally {
    await store.close();
  }
}
