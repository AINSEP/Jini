import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import type { AttributedDomainEvent, ChangeSetItemRecord, DomainEvent, NewChangeSetRecord, OutboxPort } from "@jini-ai/core/contracts/events";
import { createMediaAccessEvidence } from "../../../media/site/access-evidence.js";
import { bindInMemoryPostRepo } from "../../../posts/repo.memory.js";
import type { PostRecord } from "../../../posts/post.js";
import { createRevertRegistry } from "../appliers.js";
import { InMemoryChangeSetRepo } from "../repo.memory.js";
import { revertChangeSet, type RevertChangeSetDeps } from "../revert.js";

const scope = { workspaceId: "site" };
const record: NewChangeSetRecord = {
  id: "change", ...scope, status: "applied", summary: "Update two pages",
  createdAt: "2026-11-29T00:00:00.000Z", idempotencyKey: "edit-pages",
  actorId: "editor", actor: { id: "editor", kind: "user" },
};
const pages: PostRecord[] = [0, 1].map(position => ({
  id: `page-${position}`, ...scope, kind: "page", title: `Page ${position}`, slug: `page-${position}`,
  bodyFormat: "html", bodyHtml: `<p>Current ${position}</p>`, bodyJson: {}, status: "draft",
  updatedAt: record.createdAt, version: 2,
}));
const items: ChangeSetItemRecord[] = pages.map((page, position) => ({
  id: `item-${position}`, changeSetId: record.id, entityType: "page", entityId: page.id,
  operation: "update", position, entityVersionAtApply: 2, inversePayload: { bodyHtml: "<p>Before</p>" },
}));
const event: AttributedDomainEvent = {
  id: "event", name: "change-set.applied", occurredAt: record.createdAt, aggregateId: record.id,
  ...scope, actorId: "editor", actor: { id: "editor", kind: "user" }, payload: {},
};

function memoryFixture({ outbox }: { outbox?: OutboxPort }) {
  let nextId = 0;
  const PostRepo = bindInMemoryPostRepo({
    nowIso: () => record.createdAt, newId: () => `revision-${++nextId}`,
    hashJsonText: text => createHash("sha256").update(text).digest("hex"),
    createEvidence: createMediaAccessEvidence,
  });
  const posts = new PostRepo({}, { initialRows: pages });
  const changeSets = new InMemoryChangeSetRepo([record], items, outbox);
  // These are the real repositories' boundaries; no compensating saves implement rollback here.
  const transaction: RevertChangeSetDeps["transaction"] = ({ work }) =>
    posts.transaction({ fn: () => changeSets.transaction({ work }) });
  const registry = createRevertRegistry({});
  const deps: RevertChangeSetDeps = {
    changeSets, transaction, registry, clock: { nowMs: () => 0 }, idGen: { newId: () => "reverted-event" },
    ...(outbox ? { outbox } : {}),
  };
  return { posts, changeSets, transaction, registry, deps };
}

function failingOutbox({ enqueue }: { enqueue: OutboxPort["enqueue"] }): OutboxPort {
  return { enqueue, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} };
}

test("failed change-set publication removes its header and items and preserves existing records", async () => {
  const failure = new Error("Change-set delivery queue is unavailable");
  const changeSets = new InMemoryChangeSetRepo([record], items, failingOutbox({ enqueue: async () => { throw failure; } }));
  const pending = { ...record, id: "pending", idempotencyKey: "pending-key" };
  const pendingItem = { ...items[0]!, id: "pending-item", changeSetId: pending.id };
  await expect(changeSets.insert({ record: pending, items: [pendingItem] }, { event })).rejects.toBe(failure);
  expect(await changeSets.listByWorkspace(scope)).toEqual([record]);
  expect(await changeSets.findById({ ...scope, id: pending.id })).toBeNull();
  expect(await changeSets.findByIdempotencyKey({ ...scope, idempotencyKey: "pending-key" })).toBeNull();
  expect(await changeSets.findById({ ...scope, id: record.id })).toEqual({ changeSet: record, items });
  // Reusing the failed id exposes orphan item rows that a header-only rollback would hide.
  await changeSets.insert({ record: pending, items: [] });
  expect(await changeSets.findById({ ...scope, id: pending.id })).toEqual({ changeSet: pending, items: [] });
});

test("failed publication preserves another insert committed while delivery was pending", async () => {
  const failure = new Error("First change-set delivery was refused");
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const changeSets = new InMemoryChangeSetRepo([], [], failingOutbox({ enqueue: async delivered => {
    if (delivered.id === event.id) { await gate; throw failure; }
  } }));
  const rejected = expect(changeSets.insert({ record, items }, { event })).rejects.toBe(failure);
  const other = { ...record, id: "other", idempotencyKey: "other-key" };
  const otherItem = { ...items[0]!, id: "other-item", changeSetId: other.id };
  await changeSets.insert({ record: other, items: [otherItem] }, { event: { ...event, id: "other-event" } });
  release();
  await rejected;
  expect(await changeSets.listByWorkspace(scope)).toEqual([other]);
  expect(await changeSets.findById({ ...scope, id: other.id })).toEqual({ changeSet: other, items: [otherItem] });
});

test("memory transaction rolls back content, revisions, autosaves and change-set inserts after publication fails", async () => {
  const failure = new Error("Change-set delivery queue is unavailable");
  let reachedPublication = false;
  const f = memoryFixture({ outbox: failingOutbox({ enqueue: async () => { reachedPublication = true; throw failure; } }) });
  const page = pages[0]!;
  const changed = { ...page, bodyHtml: "<p>Changed</p>", version: 3 };
  await expect(f.transaction({ work: async () => {
    expect(await f.posts.writeAutosave({ ...scope, id: page.id, snapshot: {
      baseVersion: 2, bodyFormat: "html", bodyHtml: changed.bodyHtml, bodyJson: {}, title: page.title,
      slug: page.slug, savedAt: record.createdAt, savedByPrincipalId: "editor",
    } })).toEqual({ applied: true });
    await f.posts.save(changed);
    await f.posts.appendRevision({ ...scope, postId: page.id, seq: 3, op: "update", stateJson: changed,
      actorId: "editor", recordedAt: record.createdAt });
    expect(await f.posts.findById({ ...scope, id: page.id })).toEqual(changed);
    expect((await f.posts.listRevisions({ ...scope, postId: page.id })).map(revision => revision.stateJson)).toEqual([changed]);
    expect(await f.posts.readAutosave({ ...scope, id: page.id })).toMatchObject({ baseVersion: 2, bodyHtml: changed.bodyHtml });
    await f.changeSets.save({ ...record, status: "reverted" });
    await f.changeSets.insert({ record: { ...record, id: "new-change" },
      items: [{ ...items[0]!, id: "new-item", changeSetId: "new-change" }] }, { event });
  } })).rejects.toBe(failure);
  expect(reachedPublication).toBe(true);
  expect(await f.posts.list(scope)).toEqual(pages);
  expect(await f.posts.listRevisions({ ...scope, postId: page.id })).toEqual([]);
  expect(await f.posts.readAutosave({ ...scope, id: page.id })).toBeNull();
  expect(await f.changeSets.findById({ ...scope, id: record.id })).toEqual({ changeSet: record, items });
  expect(await f.changeSets.findById({ ...scope, id: "new-change" })).toBeNull();
});

test("memory transaction rolls back a successful change-set insert when later work fails", async () => {
  const f = memoryFixture({});
  const failure = new Error("Page update was interrupted after recording");
  const pending = { ...record, id: "pending" };
  await expect(f.transaction({ work: async () => {
    await f.posts.save({ ...pages[0]!, bodyHtml: "<p>Changed</p>", version: 3 });
    await f.changeSets.insert({ record: pending, items: [{ ...items[0]!, changeSetId: pending.id }] });
    expect(await f.changeSets.findById({ ...scope, id: pending.id })).toMatchObject({ changeSet: pending });
    throw failure;
  } })).rejects.toBe(failure);
  expect(await f.posts.list(scope)).toEqual(pages);
  expect(await f.changeSets.listByWorkspace(scope)).toEqual([record]);
  await f.changeSets.insert({ record: pending, items: [] });
  expect(await f.changeSets.findById({ ...scope, id: pending.id })).toEqual({ changeSet: pending, items: [] });
});

test("a later inverse failure restores earlier content writes through the real memory transactions", async () => {
  const f = memoryFixture({});
  const failure = new Error("The second page inverse could not be applied");
  const attempts: string[] = [];
  f.registry.register("page", "update", {
    currentVersion: async ({ entityId }) => (await f.posts.findById({ ...scope, id: entityId }))?.version ?? null,
    applyInverse: async ({ item }) => {
      attempts.push(item.entityId);
      if (item.entityId === "page-0") {
        expect((await f.posts.findById({ ...scope, id: "page-1" }))?.bodyHtml).toBe("<p>Before</p>");
        throw failure;
      }
      await f.posts.save({ ...pages[1]!, bodyHtml: "<p>Before</p>", version: 3 });
    },
  });
  await expect(revertChangeSet({ deps: f.deps, input: {
    ...scope, changeSetId: record.id, actor: { id: "editor", kind: "user" },
  } })).rejects.toBe(failure);
  expect(attempts).toEqual(["page-1", "page-0"]);
  expect(await f.posts.list(scope)).toEqual(pages);
  expect(await f.changeSets.findById({ ...scope, id: record.id })).toEqual({ changeSet: record, items });
});

test("revert publication failure restores both page content and the applied change-set status", async () => {
  const failure = new Error("Revert delivery queue is unavailable");
  const events: DomainEvent[] = [];
  const f = memoryFixture({});
  f.deps.outbox = failingOutbox({ enqueue: async delivered => {
    events.push(delivered);
    expect((await f.changeSets.findById({ ...scope, id: record.id }))?.changeSet.status).toBe("reverted");
    expect((await f.posts.list(scope)).map(page => page.bodyHtml)).toEqual(["<p>Before</p>", "<p>Before</p>"]);
    throw failure;
  } });
  f.registry.register("page", "update", {
    currentVersion: async ({ entityId }) => (await f.posts.findById({ ...scope, id: entityId }))?.version ?? null,
    applyInverse: async ({ item }) => {
      const page = pages.find(candidate => candidate.id === item.entityId)!;
      await f.posts.save({ ...page, bodyHtml: "<p>Before</p>", version: 3 });
    },
  });
  await expect(revertChangeSet({ deps: f.deps, input: {
    ...scope, changeSetId: record.id, actor: { id: "editor", kind: "user" },
  } })).rejects.toBe(failure);
  expect(events.map(delivered => delivered.name)).toEqual(["change-set.reverted"]);
  expect(await f.posts.list(scope)).toEqual(pages);
  expect(await f.changeSets.findById({ ...scope, id: record.id })).toEqual({ changeSet: record, items });
});

test("memory transaction commits both repositories and returns the work result", async () => {
  const f = memoryFixture({});
  const page = { ...pages[0]!, bodyHtml: "<p>Committed</p>", version: 3 };
  const saved = { ...record, status: "reverted" as const };
  const result = await f.transaction({ work: async () => {
    await f.posts.save(page);
    await f.changeSets.save(saved);
    return { pageId: page.id, changeSetId: saved.id };
  } });
  expect(result).toEqual({ pageId: page.id, changeSetId: saved.id });
  expect(await f.posts.findById({ ...scope, id: page.id })).toEqual(page);
  expect(await f.changeSets.findById({ ...scope, id: saved.id })).toEqual({ changeSet: saved, items });
});
