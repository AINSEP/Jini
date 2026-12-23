import { PGlite } from "@electric-sql/pglite";
import { openPgliteKernel } from "@jini-ai/db/kernel/pglite";
import { sql } from "kysely";
import { expect, test } from "vitest";

import { SqlPostRepo } from "../repo.js";

async function fixture() {
  const kernel = openPgliteKernel<unknown>({ PGlite }, {});
  await kernel.ready;
  await kernel.execute(sql`CREATE TABLE posts (id TEXT PRIMARY KEY, workspace_id TEXT, title TEXT, slug TEXT, body_json TEXT, status TEXT,
    kind TEXT, body_format TEXT, body_html TEXT, updated_at TEXT, version INTEGER, seo_ext_json TEXT, ext TEXT DEFAULT '{}')`);
  const insert = (id: string, bodyHtml: string) => kernel.execute(sql`INSERT INTO posts
    (id, workspace_id, title, slug, status, kind, body_format, body_html, updated_at, version)
    VALUES (${id}, 'site', 'Post', ${id}, 'draft', 'post', 'html', ${bodyHtml}, '2026-01-01T00:00:00.000Z', 1)`);
  // Only `kernel` is read by the method under test.
  const repo = new SqlPostRepo({ kernel } as unknown as ConstructorParameters<typeof SqlPostRepo>[0]);
  return { kernel, repo, insert };
}

test("listMentioning on Postgres accepts no indexed ids and matches any casing of a data attribute", async () => {
  const f = await fixture();
  try {
    await f.insert("literal", '<img src="/m/photo/original">');
    await f.insert("mixed-case", '<div Data-Media-Slug="ph&#111;to"></div>');
    await f.insert("plain", "<p>nothing</p>");
    const found = await f.repo.listMentioning({ workspaceId: "site", keys: ["photo"], ids: [] });
    expect(found.map(post => post.id).sort()).toEqual(["literal", "mixed-case"]);
    expect(await f.repo.listMentioning({ workspaceId: "site", keys: [], ids: [] })).toEqual([]);
  } finally { await f.kernel.close(); }
});
