import { expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { sql } from "kysely";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { bindRevisionThinning } from "../revision-thinning.js";

it("BUG J-B35: refuses a nonexistent calendar date without issuing a thinning preview", async () => {
  const kernel = sqliteKernel<unknown>({ source: new Database(":memory:") });
  try {
    await kernel.execute(sql`CREATE TABLE post_revisions (workspace_id TEXT, post_id TEXT, id TEXT, seq INTEGER, recorded_at TEXT, state_json TEXT)`);
    await kernel.execute(sql`INSERT INTO post_revisions VALUES
      ('site', 'post-a', 'old', 1, '2026-02-28T00:00:00.000Z', '{"kind":"post"}'),
      ('site', 'post-a', 'new', 2, '2026-03-02T00:00:00.000Z', '{"kind":"post"}')`);
    const put = vi.fn(() => ({ token: "tok-a", deadline: 100 }));
    const binding = bindRevisionThinning({
      kernel: kernel as unknown as Parameters<typeof bindRevisionThinning>[0]["kernel"],
      postRevisionLockKey: () => "post-a", clock: () => Date.parse("2026-11-25"), authorize: async () => {},
      publishedRefs: async () => false, restoreRefs: async () => false, undoRefs: async () => false,
      previewStore: { put, take: () => null },
    });

    await expect(binding.preview({ principal: "owner", scope: { workspaceId: "site", postId: "post-a", kind: "post" }, before: "2026-02-29" }))
      .rejects.toThrow("Choose a past date (YYYY-MM-DD) to thin revisions recorded before it.");
    expect(put.mock.calls).toEqual([]);
  } finally {
    await kernel.close();
  }
});
