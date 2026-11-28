import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createMediaAccessEvidence } from "../../media/site/access-evidence.js";
import { PostVersionConflictError, type PostRecord } from "@jini-ai/cms/posts/post";
import { retirePostForReplacement } from "../post-retire.js";
import { bindInMemoryPostRepo } from "../repo.memory.js";
import type { RemovePostFn } from "../post-trash.js";

it("BUG J-B33: retirement preserves a post edited during replacement slug lookup", async () => {
  const now = "2026-11-25T00:00:00.000Z";
  const row: PostRecord = { id: "post", workspaceId: "site", title: "Old", slug: "old", kind: "post", status: "draft",
    bodyJson: { type: "doc", content: [] }, bodyFormat: "doc", bodyHtml: null, updatedAt: now, version: 1 };
  const newer = { ...row, title: "Concurrent edit", version: 2 };
  const InMemoryPostRepo = bindInMemoryPostRepo({ nowIso: () => now, newId: () => "revision",
    hashJsonText: text => createHash("sha256").update(text).digest("hex"), createEvidence: createMediaAccessEvidence });
  class Repo extends InMemoryPostRepo {
    override async findBySlug(input: Parameters<InstanceType<typeof InMemoryPostRepo>["findBySlug"]>[0]) {
      if (input.slug === "old-replaced-20261125") await this.save(newer);
      return super.findBySlug(input);
    }
  }
  const repo = new Repo({}, { initialRows: [row] });
  const remove: RemovePostFn = async ({ workspaceId, id, at, expectedVersion }) => {
    const current = await repo.findById({ workspaceId, id });
    if (current === null) return { ok: false, reason: "not-found" };
    if (current.version !== expectedVersion) return { ok: false, reason: "version-changed" };
    await repo.save({ ...current, deletedAt: at, version: current.version + 1 });
    return { ok: true, version: current.version + 1 };
  };
  const outbox = { enqueue: vi.fn(), claimPending: vi.fn(), markDelivered: vi.fn(), markFailed: vi.fn() };
  const error = await retirePostForReplacement({
    deps: { repo, clock: { nowMs: () => Date.parse(now) }, outbox, remove },
    input: { workspaceId: "site", id: "post", expectedVersion: 1, today: "20261125" },
  }).then(() => null, (cause: unknown) => cause);

  expect(await repo.findById({ workspaceId: "site", id: "post" })).toEqual(newer);
  expect(error).toBeInstanceOf(PostVersionConflictError);
  expect(error).toMatchObject({ expectedVersion: 1, currentVersion: 2 });
  expect(await repo.listRevisions({ workspaceId: "site", postId: "post" })).toEqual([]);
});
