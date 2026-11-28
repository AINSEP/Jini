import { expect, test, vi } from "vitest";
import Database from "better-sqlite3";
import { sql } from "kysely";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { createMediaTrashAdapter } from "../adapters/media.js";

test("BUG J-B42: revisiting the same trash marker and timestamp emits only one change", async () => {
  const kernel = sqliteKernel<unknown>({ source: new Database(":memory:") });
  try {
    await kernel.execute(sql`CREATE TABLE media (id TEXT, workspace_id TEXT, version INTEGER, status TEXT, kind TEXT, updated_at TEXT)`);
    await kernel.execute(sql`INSERT INTO media VALUES ('asset', 'site', 1, 'active', 'image', 'before')`);
    const changed = vi.fn(async () => {});
    const adapter = createMediaTrashAdapter({ db: kernel, purgeAsset: vi.fn(), isReferencedError: () => false, changes: { changed } });
    const input = { workspaceId: "site", entityId: "asset", at: "2026-11-25T00:00:00Z", expectedVersion: null };

    expect(await adapter.hide(input)).toMatchObject({ ok: true, version: 2 });
    expect(await adapter.hide(input)).toMatchObject({ ok: true, version: 2 });

    expect(await kernel.query(sql`SELECT status, version FROM media WHERE id = 'asset'`)).toEqual([{ status: "trashed", version: 2 }]);
    expect(changed.mock.calls).toEqual([[{ workspaceId: "site", mediaId: "asset", kind: "image", marker: "v2:2026-11-25T00:00:00Z" }]]);
  } finally {
    await kernel.close();
  }
});
