import { PGlite } from "@electric-sql/pglite";
import { openPgliteKernel } from "@jini-ai/db/kernel/pglite";
import { sql } from "kysely";
import { expect, test } from "vitest";
import { backfillPostSearchIndex, postSearchIndexFor } from "../search-index.js";
import type { PostSearchKernel } from "../search-index.contract.js";
import { pgPostSearchFor } from "../search-index.postgres.js";

test("BUG Q-JB02-6: backfill does not replace a live edit's newer search document", { timeout: 20_000 }, async () => {
  const kernel = openPgliteKernel<unknown>({ PGlite });
  try {
    await kernel.execute(sql`CREATE TABLE posts (id TEXT PRIMARY KEY, workspace_id TEXT, kind TEXT, status TEXT, title TEXT,
      slug TEXT, body_json TEXT, body_format TEXT, body_html TEXT, deleted_at TEXT, updated_at TEXT)`);
    await kernel.execute(sql`CREATE TABLE post_search_document (
      post_id TEXT PRIMARY KEY, title TEXT, slug TEXT, body_text TEXT, search tsvector)`);
    await kernel.execute(sql`INSERT INTO posts (id, workspace_id, kind, status, title, slug, body_format, updated_at)
      VALUES ('post-a', 'site', 'post', 'published', 'Orchid', 'garden', 'doc', '2026-11-28T00:00:00.000Z')`);
    const config = { searchConfig: "simple", projectionVersionSettingId: "projection" };
    const search = postSearchIndexFor({ kernel, config });
    const query = { workspaceId: "site", limit: 10 };
    expect(await search.search({ ...query, terms: ["orchid"] })).toStrictEqual([]);

    let edited = false;
    async function commitEdit() {
      edited = true;
      await kernel.transaction(async () => {
        await kernel.execute(sql`UPDATE posts SET title = 'Marigold' WHERE id = 'post-a'`);
        await pgPostSearchFor(config).upsert({ kernel, document: { postId: "post-a", title: "Marigold", slug: "garden", bodyText: "" } });
      });
    }
    // PGlite serializes clients. Schedule the live write at the storage port to model
    // PostgreSQL's interleaving after an unlocked read, while executing both writes as real SQL.
    const interleaved: PostSearchKernel = {
      ...kernel,
      run: async (fn) => {
        let unlockedRead = false;
        const value = await kernel.run((db) => fn(db.withPlugin({
          transformQuery(args) {
            if (args.node.kind === "SelectQueryNode") {
              const statement = db.getExecutor().compileQuery(args.node, args.queryId).sql;
              unlockedRead = statement.includes('"post_search_document"') && !/\bfor (?:no key )?update\b/i.test(statement);
            }
            return args.node;
          },
          async transformResult({ result }) { return result; },
        })));
        if (unlockedRead && !edited) await commitEdit();
        return value;
      },
    };
    await backfillPostSearchIndex({ kernel: interleaved, config });
    if (!edited) await commitEdit(); // A protected read lets the edit proceed after the scan.

    expect({
      current: (await search.search({ ...query, terms: ["marigold"] })).map(({ id, title }) => ({ id, title })),
      stale: (await search.search({ ...query, terms: ["orchid"] })).map(({ id }) => id),
    }).toStrictEqual({ current: [{ id: "post-a", title: "Marigold" }], stale: [] });
  } finally {
    await kernel.close();
  }
});
