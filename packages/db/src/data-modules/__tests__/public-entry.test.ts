import { expect, test } from "vitest";
import { sql } from "kysely";
import Database from "better-sqlite3";
import { PGlite } from "@electric-sql/pglite";
import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { openPgliteKernel } from "@jini-ai/db/kernel/pglite";
import { declareDataModule, type DataModuleDecl, type PluginCoreTables } from "@jini-ai/db/data-modules";
import { listColumns, listIndexes } from "@jini-ai/db/kernel";
import { exerciseDataModules } from "./public-proof.js";

for (const [name, open] of [
  ["SQLite", () => openMemorySqliteKernel<PluginCoreTables>({ open: (file, options) => new Database(file, options) })],
  ["PGlite", () => openPgliteKernel<PluginCoreTables>({ PGlite })],
] as const) {
  test(`public data-modules entry preserves persisted names and provenance on ${name}`, async () => {
    const store = open();
    try { await exerciseDataModules({ store }); }
    finally { await store.close(); }
  });

  test(`reconciling nullable non-key columns with no declared indexes retains data on ${name}`, async () => {
    const store = open();
    const decl: DataModuleDecl = { pluginId: "nullable", pluginTier: "tier-2",
      provenance: { sourceUrl: "builtin://nullable", publisher: "fixture" },
      tables: [{ name: "records", columns: [
        { name: "id", type: "TEXT", primaryKey: true },
        { name: "body", type: "TEXT", primaryKey: false },
      ] }] };
    const required = { db: store, dbPath: ":memory:", decl };
    try {
      expect(await declareDataModule(required)).toEqual({ ok: true, created: ["p_nullable__records"], altered: [], snapshotPath: null });
      await store.run(db => sql`INSERT INTO p_nullable__records (id, body) VALUES ('row', NULL)`.execute(db));
      expect(await declareDataModule(required)).toEqual({ ok: true, created: [], altered: [], snapshotPath: null });
      const columns = await listColumns({ kernel: store, table: "p_nullable__records" });
      expect(columns.find(column => column.name === "body")).toMatchObject({ name: "body", notNull: false, primaryKey: false });
      expect([...(await listIndexes({ kernel: store, table: "p_nullable__records" })).values()]).toEqual([]);
      const result = await store.run(db => sql`SELECT id, body FROM p_nullable__records`.execute(db));
      expect(result.rows).toEqual([{ id: "row", body: null }]);
    } finally { await store.close(); }
  });
}
