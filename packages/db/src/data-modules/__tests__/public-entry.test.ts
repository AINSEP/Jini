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

  test(`reconciliation preserves implicit primary-key nullability and nullable columns on ${name}`, async () => {
    const store = open();
    const decl: DataModuleDecl = {
      pluginId: "notes", pluginTier: "tier-2", provenance: { sourceUrl: "builtin://notes", publisher: "test" },
      tables: [{ name: "records", columns: [
        { name: "id", type: "TEXT", primaryKey: true },
        { name: "body", type: "TEXT", notNull: false },
        { name: "label", type: "TEXT" },
      ], indexes: [{ name: "by_body", columns: ["body"] }] }],
    };
    try {
      expect(await declareDataModule({ db: store, dbPath: ":memory:", decl })).toEqual({
        ok: true, created: ["p_notes__records"], altered: [], snapshotPath: null,
      });
      await store.execute(sql`INSERT INTO p_notes__records (id, body, label) VALUES ('saved', NULL, 'retained')`);
      const withoutIndexes: DataModuleDecl = { ...decl, tables: [{ name: "records", columns: decl.tables[0]!.columns }] };
      expect(await declareDataModule({ db: store, dbPath: ":memory:", decl: withoutIndexes })).toEqual({
        ok: true, created: [], altered: [], snapshotPath: null,
      });
      expect(await listColumns({ kernel: store, table: "p_notes__records" })).toEqual([
        { name: "id", type: "text", notNull: name === "PGlite", primaryKey: true },
        { name: "body", type: "text", notNull: false, primaryKey: false },
        { name: "label", type: "text", notNull: false, primaryKey: false },
      ]);
      expect([...(await listIndexes({ kernel: store, table: "p_notes__records" })).values()]).toEqual([
        { name: "idx_p_notes__records__by_body", columns: ["body"], unique: false },
      ]);
      expect(await store.query(sql`SELECT id, body, label FROM p_notes__records`)).toEqual([
        { id: "saved", body: null, label: "retained" },
      ]);
    } finally { await store.close(); }
  });
}
