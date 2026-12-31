import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { sql } from "kysely";
import { expect, test } from "vitest";
import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { postRevisionLockKey } from "@jini-ai/core/contracts/site/post-revision-lock";
import { createMediaAccessEvidence } from "../../../media/site/access-evidence.js";
import { updatePost } from "../../post-update.js";
import type { PostRecord } from "../../post.js";
import { SqlPostRepo } from "../repo.js";
import { sqlitePostSearch } from "../search-index.sqlite.js";

test("BUG Q-JB02-5: an unversioned edit cannot revive a post trashed during its before-save hook", async () => {
  const kernel = openMemorySqliteKernel<unknown>({ open: (path, options) => new Database(path, options) });
  try {
    await kernel.execute(sql`CREATE TABLE posts (id TEXT PRIMARY KEY, workspace_id TEXT, title TEXT, slug TEXT, body_json TEXT, status TEXT,
      kind TEXT, body_format TEXT, body_html TEXT, updated_at TEXT, version INTEGER, seo_ext_json TEXT, ext TEXT, deleted_at TEXT,
      template_choice TEXT, overrides_theme_page BOOLEAN, member_access_json TEXT, autosave_json TEXT,
      created_by_principal_id TEXT, created_at TEXT, publish_at TEXT, created_by_kind TEXT, featured_media_id TEXT, author TEXT, show_author BOOLEAN)`);
    await kernel.execute(sql.raw(readFileSync(new URL("../../../../migrations/posts-published-at.sql", import.meta.url), "utf8")));
  await kernel.execute(sql`CREATE TABLE post_revisions (id TEXT PRIMARY KEY, post_id TEXT, workspace_id TEXT, seq INTEGER, op TEXT,
      state_json TEXT, content_hash TEXT, actor_id TEXT, delegated_by_workspace_id TEXT, delegated_by_id TEXT, restored_from TEXT, recorded_at TEXT, actor_kind TEXT)`);
    await kernel.execute(sql`CREATE TABLE post_search_document (post_id TEXT PRIMARY KEY, title TEXT, slug TEXT, body_text TEXT)`);
    const nowIso = () => "2026-11-28T12:01:00.000Z";
    const deletedAt = "2026-11-28T12:00:00.000Z";
    const repo = new SqlPostRepo({
      kernel, search: sqlitePostSearch, mediaAccessEvidence: createMediaAccessEvidence(), nowIso,
      newId: () => "edit-revision", hashJsonText: (s) => createHash("sha256").update(s).digest("hex"), postRevisionLockKey,
    });
    const key = { workspaceId: "site", id: "post-a" };
    const bodyJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Original body" }] }] };
    const original: PostRecord = {
      ...key, title: "Original title", slug: "original", kind: "post", status: "draft", bodyJson, bodyFormat: "doc",
      bodyHtml: null, updatedAt: "2026-11-28T11:00:00.000Z", version: 1,
    };
    await repo.save(original);
    const [result] = await Promise.allSettled([updatePost({
      input: { ...key, title: "Stale title", slug: "original", status: "draft", bodyJson },
      deps: {
        repo, clock: { nowMs: () => Date.parse(nowIso()) }, reservedSegments: new Set(),
        postPublicPath: ({ slug }) => `/${slug}`, isDeepStrictEqual,
        outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} },
        beforeSaveHook: async () => {
          await repo.softDelete({ ...key, deletedAt, updatedAt: deletedAt, version: 2 });
          expect(await repo.findById(key)).toMatchObject({ deletedAt, title: "Original title", version: 2 });
          return {};
        },
      },
    })]);

    expect(result).toMatchObject({ status: "rejected", reason: { message: "post 'post-a' was not found" } });
    expect(await repo.findById(key)).toMatchObject({ deletedAt, title: "Original title", version: 2, updatedAt: deletedAt });
    expect(await repo.listRevisions({ workspaceId: key.workspaceId, postId: key.id })).toStrictEqual([]);
  } finally {
    await kernel.close();
  }
});
