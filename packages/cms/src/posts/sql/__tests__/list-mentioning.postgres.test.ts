import { PGlite } from "@electric-sql/pglite";
import { openPgliteKernel } from "@jini-ai/db/kernel/pglite";
import { sql } from "kysely";
import { expect, test } from "vitest";

import { SqlPostRepo } from "../repo.js";
import { PGLITE_BOOT_TIMEOUT_MS } from "../../../core/__tests__/support/pglite-boot-timeout.js";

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

test("listMentioning on Postgres accepts no indexed ids and matches any casing of a data attribute", { timeout: PGLITE_BOOT_TIMEOUT_MS }, async () => {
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

test("listMentioning on Postgres reads jsonb columns, including references the stored JSON had escaped", { timeout: PGLITE_BOOT_TIMEOUT_MS }, async () => {
  const f = await fixture();
  try {
    await f.kernel.execute(sql`ALTER TABLE posts ALTER COLUMN body_json TYPE jsonb USING body_json::jsonb`);
    await f.kernel.execute(sql`ALTER TABLE posts ALTER COLUMN seo_ext_json TYPE jsonb USING seo_ext_json::jsonb`);
    const insert = (id: string, bodyJson: string, seo: string | null = null) => f.kernel.execute(sql`INSERT INTO posts
      (id, workspace_id, title, slug, status, kind, body_format, body_json, seo_ext_json, updated_at, version)
      VALUES (${id}, 'site', 'Post', ${id}, 'draft', 'post', 'doc', ${bodyJson}::jsonb, ${seo}::jsonb, '2026-01-01T00:00:00.000Z', 1)`);
    await insert("literal", '{"src":"/m/photo/original"}');
    await insert("slashes", '{"src":"\\/m\\/photo\\/original"}');
    await insert("unicode", '{"data-media-slug":"ph\\u006fto"}');
    await insert("percent", '{"src":"/m/ph%6Fto/original"}');
    await insert("entity", '{"html":"<div Data-Media-Slug=\\"ph&#111;to\\"></div>"}');
    await insert("seo", '{}', '{"ogImage":"/m/photo/original"}');
    await insert("other", '{"src":"/m/other/original"}', '{"title":"nothing"}');
    const found = await f.repo.listMentioning({ workspaceId: "site", keys: ["photo"], ids: [] });
    expect(found.map(post => post.id).sort()).toEqual(["entity", "literal", "percent", "seo", "slashes", "unicode"]);
  } finally { await f.kernel.close(); }
});
