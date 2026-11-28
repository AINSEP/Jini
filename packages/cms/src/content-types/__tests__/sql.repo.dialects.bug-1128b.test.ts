import Database from "better-sqlite3";
import { sql } from "kysely";
import { expect, test } from "vitest";
import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { SqlContentTypeRepo } from "../sql/index.js";
import { updateContentTypeFields, type UpdateContentTypeFieldsRequired } from "../write-service.js";
import { CONTENT_TYPE_TABLES, createTables } from "./support/content-type-tables.fixture.js";

test("BUG Q-JB02-2: only one schema edit can commit against the same content type version", async () => {
  const kernel = openMemorySqliteKernel<unknown>({ open: (path, options) => new Database(path, options) });
  try {
    await createTables(kernel, "sqlite");
    const repo = new SqlContentTypeRepo({ kernel, tables: CONTENT_TYPE_TABLES, declaredOwners: {} });
    const key = { workspaceId: "site", key: "recipe" };
    const fields = [{ name: "servings", kind: "integer" as const, required: false, queryable: false }];
    await repo.save({ ...key, fields, label: "Recipe", status: "active", version: 3, tombstonedAt: null });
    const deps: UpdateContentTypeFieldsRequired["deps"] = {
      repo,
      clock: { nowMs: () => Date.UTC(2026, 10, 28) },
      ids: { newId: () => "unused" },
      authorize: async () => ({ allowed: true, reason: "matched" }),
      indexProvisioner: { provisionIndexesForNewContentType: async () => {}, applyFieldIndexTransitions: async () => {} },
      outbox: { enqueue: async () => {} },
    };
    const input = { ...key, fields, expectedVersion: 3 };
    const firstEdit = () => updateContentTypeFields({ deps, input: { ...input, actorId: "first-editor", label: "First edit" } });
    let firstResult: Awaited<ReturnType<typeof firstEdit>> | undefined;
    let firstRead = true;
    const secondResult = await updateContentTypeFields({
      input: { ...input, actorId: "second-editor", label: "Second edit" },
      deps: { ...deps, repo: {
        save: repo.save.bind(repo),
        appendRevision: repo.appendRevision.bind(repo),
        transaction: repo.transaction.bind(repo),
        findByKey: async (params) => {
          const snapshot = await repo.findByKey(params);
          if (firstRead) {
            firstRead = false;
            // Only an unlocked snapshot lets the other edit commit before this one continues.
            if (!kernel.inTransaction()) firstResult = await firstEdit();
          }
          return snapshot;
        },
      } },
    });

    const firstWentFirst = firstResult !== undefined;
    firstResult ??= await firstEdit();
    const [winner, stale] = firstWentFirst ? [firstResult, secondResult] : [secondResult, firstResult];
    const label = firstWentFirst ? "First edit" : "Second edit";
    const actor = firstWentFirst ? "first-editor" : "second-editor";
    const stored = await repo.findByKey(key);
    const revisions = await kernel.query<{ actor_id: string }>(sql`SELECT actor_id FROM content_type_revisions ORDER BY seq`);
    expect(winner).toMatchObject({ ok: true, value: { contentType: { label, version: 4 } } });
    expect(stale).toMatchObject({ ok: false, error: {
      name: "VersionConflictError", message: "expected version 3 for content type 'recipe', found 4",
    } });
    expect(stored).toStrictEqual({ ...key, fields, label, status: "active", version: 4, tombstonedAt: null });
    expect(revisions).toStrictEqual([{ actor_id: actor }]);
  } finally {
    await kernel.close();
  }
});
