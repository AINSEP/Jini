import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { test } from "vitest";
import { SqlTaxonomyRepo, SqlTermRepo } from "../sql/index.js";
import { renameTerm } from "../write-service.js";
import type { Term } from "../write-contracts.js";
import { createTables, TAXONOMY_TABLES } from "./support/taxonomy-tables.fixture.js";

test("BUG Q-JB04-6: renaming a SQL term preserves its parent and status and advances its stored version", async () => {
  const kernel = sqliteKernel<unknown>({ source: new Database(":memory:") });
  const workspaceId = "ws";
  const oldTime = "2026-11-27T00:00:00.000Z";
  const newTime = "2026-11-28T00:00:00.000Z";
  const sqlDeps = { kernel, workspaceId, tables: TAXONOMY_TABLES };
  const taxonomies = new SqlTaxonomyRepo(sqlDeps);
  const terms = new SqlTermRepo(sqlDeps);

  try {
    await createTables(kernel, "sqlite");
    await taxonomies.insert({ id: "tax", name: "Topics", hierarchical: true, status: "active", updatedAt: oldTime, version: 1 });
    const original: Term = { id: "child", taxonomyId: "tax", parentId: "parent", name: "Before", status: "deprecated", updatedAt: oldTime, version: 7 };
    await terms.insert({ ...original, id: "parent", parentId: null, name: "Parent", status: "active", version: 1 });
    await terms.insert(original);

    const renamed = await renameTerm({
      deps: {
        workspaceId, taxonomies, terms, transaction: args => taxonomies.transaction(args),
        authorize: async () => ({ allowed: true, reason: "fixture" }),
        clock: { nowMs: () => Date.parse(newTime) }, idGen: { newId: () => "unused" },
        entryTerms: { upsert: async () => {} }, contentLookup: { resolve: async () => null },
        revisions: { insert: async () => {} }, stampWatermark: () => {}, outbox: { enqueue: async () => {} },
      },
      principalId: "editor", termId: "child", newName: "After",
    });
    const expected = { ...original, name: "After", updatedAt: newTime, version: 8 };
    assert.deepEqual(await terms.findByIdFull({ id: "child" }), expected);
    assert.deepEqual(renamed, expected);
  } finally {
    await kernel.close();
  }
});
