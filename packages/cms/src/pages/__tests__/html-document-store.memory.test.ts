import type { PageMediaEmbedLookup } from "../authoring-html.js";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { InMemoryPagesHtmlDocumentStore } from "../html-document-store.memory.js";
import { PageConcurrentEditError, PageKindMismatchError, PageNotFoundError } from "../html-document-store.js";
import type { PostRepoPort, PostRecord } from "../../posts/post.js";
import type { OutboxPort } from "@jini-ai/core/contracts/events";
import { bindInMemoryPostRepo } from "../../posts/repo.memory.js";
import { createMediaAccessEvidence } from "../../media/site/access-evidence.js";
import { InMemoryEntryRefsRepo } from "../../widgets/entry-refs.memory.js";
import { restoredEntryRefs } from "../html-inverse.js";
import { EntityNotLiveError } from "../../core/entity-liveness.js";
import type { WidgetSlugLookupPort } from "../../widgets/widget-slug-normalization.js";

it("a store never crosses scope even with equal post IDs", async () => {
  const other: PostRecord = { id: "p", workspaceId: "other", kind: "page", title: "P", slug: "p", bodyJson: {}, bodyFormat: "html", bodyHtml: "secret", status: "draft", version: 1, updatedAt: "now" };
  const findById = vi.fn(async ({ workspaceId, id }: { workspaceId?: string; id: string }) => other.id === id && (workspaceId === undefined || workspaceId === other.workspaceId) ? other : null);
  const repo = { findById } as unknown as PostRepoPort;
  const store = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId: "mine", postId: "p" }, deps: { repo, clock: { nowMs: () => 0 }, reportUnindexedRef: () => {}, restoredEntryRefs: () => [] } });
  await expect(store.read()).rejects.toBeInstanceOf(PageNotFoundError);
  expect(findById).toHaveBeenCalledWith({ workspaceId: "mine", id: "p" });
});

const scope = { workspaceId: "site", postId: "page" };
const key = { workspaceId: "site", id: "page" };
const before = "2026-11-19T00:00:00.000Z";
const now = "2026-11-20T12:00:00.000Z";
const docBody = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Before" }] }] };
const htmlBody = `<main><div data-embed-config='{"type":"media","id":"asset-7"}'></div></main>`;
const post: PostRecord = { ...key, kind: "page", title: "Page", slug: "page", bodyJson: docBody,
  bodyFormat: "doc", bodyHtml: null, status: "draft", version: 7, updatedAt: before };

function setup(row: PostRecord, actorId?: string, resolveMediaEmbed?: PageMediaEmbedLookup) {
  let n = 0;
  const InMemoryPostRepo = bindInMemoryPostRepo({ nowIso: () => now, newId: () => `revision-${++n}`,
    hashJsonText: text => createHash("sha256").update(text).digest("hex"), createEvidence: createMediaAccessEvidence });
  const repo = new InMemoryPostRepo({}, { initialRows: [row] });
  const entryRefsRepo = new InMemoryEntryRefsRepo();
  const enqueue = vi.fn<OutboxPort["enqueue"]>();
  const validatePluginEmbeds = vi.fn(async (_input: { workspaceId: string; html: string }) => [{ code: "fixture-warning", message: "Review page embed" }]);
  const report = () => {};
  const deps = {
    repo, entryRefsRepo, validatePluginEmbeds, resolveMediaEmbed, outbox: {
      enqueue, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {},
    },
    clock: { nowMs: () => Date.parse(now) }, reportUnindexedRef: report,
    restoredEntryRefs: (input: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...input, report }),
  };
  const store = new InMemoryPagesHtmlDocumentStore({ scope: { ...scope, ...(actorId === undefined ? {} : { actorId }) }, deps });
  return { store, repo, entryRefsRepo, validatePluginEmbeds, enqueue };
}

it("rejects unusable media markers before conversion or save leaves a revision", async () => {
  const { store, repo } = setup(post, undefined, async ({ workspaceId, ref }) => {
    expect(workspaceId).toBe(key.workspaceId);
    return ref.id === "asset-7" && ref.variant === null;
  });
  const missing = `<div data-embed-config='{"type":"media","slug":""}'></div>`;
  const invalidVariant = `<div data-embed-config='{"type":"media","id":"asset-7","variant":"bad/name"}'></div>`;
  await expect(store.ensureHtmlFormat({ seedHtml: missing })).rejects.toThrow("A media embed needs a valid asset ID or slug");
  expect((await repo.findById(key))?.version).toBe(7);
  await store.ensureHtmlFormat({ seedHtml: htmlBody });
  expect(await store.read()).toBe(htmlBody);
  await expect(store.write({ html: invalidVariant })).rejects.toThrow("A media embed needs a valid asset ID or slug");
  const missingAsset = `<div data-embed-config='{"type":"media","id":"gone"}'></div>`;
  await expect(store.write({ html: missingAsset })).rejects.toThrow("unavailable in this workspace");
  expect(await store.read()).toBe(htmlBody);
  expect((await repo.findById(key))?.version).toBe(8);
});

it("converting a scheduled page records the old and new bodies, adds active references and announces its go-live", async () => {
  const publishAt = "2026-11-20T11:00:00.000Z";
  const { store, repo, entryRefsRepo, validatePluginEmbeds, enqueue } = setup({ ...post, status: "published", publishAt }, "editor");
  expect(store.capturedVersion()).toBeNull();
  await store.ensureHtmlFormat({ seedHtml: htmlBody, expectedVersion: 7 });
  expect(await store.read()).toBe(htmlBody);
  expect(store.capturedVersion()).toBe(8);
  expect(store.embedWarnings()).toEqual([{ code: "fixture-warning", message: "Review page embed" }]);
  expect(validatePluginEmbeds.mock.calls).toEqual([[{ workspaceId: "site", html: htmlBody }]]);
  expect((await repo.listRevisions(scope)).map(({ seq, actorId, stateJson }) => [
    seq, actorId, stateJson.bodyFormat, stateJson.bodyHtml, stateJson.bodyJson,
  ])).toEqual([[7, "editor", "doc", null, docBody], [8, "editor", "html", htmlBody, docBody]]);
  expect(await entryRefsRepo.findByTarget({ workspaceId: "site", targetKind: "asset", targetId: "asset-7" })).toMatchObject([
    { workspaceId: "site", sourceEntryId: "page", sourceKind: "page-html-embed", targetKind: "asset", targetId: "asset-7" },
  ]);
  expect(enqueue.mock.calls).toEqual([[{
    id: "page-entry.published-at-2026-11-20T11:00:00.000Z", name: "entry.published", occurredAt: publishAt,
    aggregateId: "page", workspaceId: "site", payload: { entryId: "page", contentType: "page" },
  }]]);
  await store.ensureHtmlFormat({ seedHtml: "<p>not a replacement</p>", expectedVersion: 8 });
  expect((await repo.findById(key))?.bodyHtml).toBe(htmlBody);
  expect((await repo.listRevisions(scope)).map(row => row.seq)).toEqual([7, 8]);
});

it("conversion refuses a wrong document kind or an outdated basis without writing a revision", async () => {
  const wrongKind = setup({ ...post, kind: "post" });
  await expect(wrongKind.store.ensureHtmlFormat({ seedHtml: htmlBody })).rejects.toThrow(PageKindMismatchError);
  await expect(wrongKind.store.read()).rejects.toThrow(PageNotFoundError);
  expect((await wrongKind.repo.findById(key))?.bodyFormat).toBe("doc");
  expect(await wrongKind.repo.listRevisions(scope)).toEqual([]);

  const { store, repo } = setup(post);
  await expect(store.ensureHtmlFormat({ seedHtml: htmlBody, expectedVersion: 6 }))
    .rejects.toThrow("page 'page' is at version 7, not the expected version 6");
  expect(await repo.findById(key)).toEqual(post);
  expect(await repo.listRevisions(scope)).toEqual([]);
});

it("a read basis is required and an older editor cannot overwrite an already committed HTML write", async () => {
  const start = { ...post, bodyFormat: "html" as const, bodyHtml: "<p>before</p>" };
  const { store, repo, entryRefsRepo, validatePluginEmbeds } = setup(start);
  const stale = new InMemoryPagesHtmlDocumentStore({ scope, deps: { repo, clock: { nowMs: () => Date.parse(now) },
    reportUnindexedRef: () => {}, restoredEntryRefs: () => [] } });
  await expect(store.write({ html: htmlBody })).rejects.toThrow("called before read()");
  expect(validatePluginEmbeds.mock.calls).toEqual([]);
  expect(await store.read()).toBe("<p>before</p>");
  expect(await stale.read()).toBe("<p>before</p>");
  await store.write({ html: "<p>before</p>" });
  expect(await repo.listRevisions(scope)).toEqual([]);
  await store.write({ html: htmlBody });
  await expect(stale.write({ html: htmlBody })).rejects.toThrow(PageConcurrentEditError);
  expect((await repo.findById(key))?.bodyHtml).toBe(htmlBody);
  expect(store.capturedVersion()).toBe(8);
  expect(stale.capturedVersion()).toBe(7);
  expect((await repo.listRevisions(scope)).map(({ seq, actorId }) => [seq, actorId])).toEqual([[8, "system"]]);
  expect((await entryRefsRepo.findBySource({ workspaceId: "site", sourceEntryId: "page" })).map(ref => ref.targetId)).toEqual(["asset-7"]);
});

it("restore writes exact pre-edit bodies and references without running new authoring hooks", async () => {
  const start = { ...post, bodyFormat: "html" as const, bodyHtml: htmlBody };
  const { store, repo, validatePluginEmbeds, entryRefsRepo } = setup(start);
  await store.restore({ inverse: { format: "html", html: htmlBody }, expectedVersion: 7 });
  expect(await repo.listRevisions(scope)).toEqual([]);
  const previous = `<div data-embed-config='{"type":"media","id":"asset-8"}'>  Exact whitespace </div>`;
  await store.restore({ inverse: { format: "html", html: previous }, expectedVersion: 7 });
  expect(await store.read()).toBe(previous);
  expect((await entryRefsRepo.findBySource({ workspaceId: "site", sourceEntryId: "page" })).map(ref => ref.targetId)).toEqual(["asset-8"]);
  await expect(store.restore({ inverse: { format: "doc", bodyJson: docBody }, expectedVersion: 7 })).rejects
    .toThrow("page 'page' changed after this edit was made — the newer version was kept");
  await store.restore({ inverse: { format: "doc", bodyJson: docBody }, expectedVersion: 8 });
  expect(await repo.findById(key)).toMatchObject({ bodyFormat: "doc", bodyHtml: null, bodyJson: docBody, version: 9 });
  expect(store.capturedVersion()).toBe(9);
  expect(await entryRefsRepo.findBySource({ workspaceId: "site", sourceEntryId: "page" })).toEqual([]);
  expect((await repo.listRevisions(scope)).map(({ seq, stateJson }) => [seq, stateJson.bodyFormat])).toEqual([[8, "html"], [9, "doc"]]);
  expect(validatePluginEmbeds.mock.calls).toEqual([]);
});

it("a slug-only widget marker is stored with the id the injected lookup returns, scoped to this workspace", async () => {
  const start = { ...post, bodyFormat: "html" as const, bodyHtml: "<p>before</p>" };
  const { repo, entryRefsRepo } = setup(start);
  expect(await entryRefsRepo.findBySource({ workspaceId: "site", sourceEntryId: "page" })).toEqual([]);
  const findBySlug = vi.fn(async ({ slug }: { workspaceId: string; type: string; slug: string }) =>
    slug === "contact-form" ? { id: "widget-9" } : null);
  const store = new InMemoryPagesHtmlDocumentStore({ scope, deps: { repo, entryRefsRepo, clock: { nowMs: () => Date.parse(now) },
    reportUnindexedRef: () => {}, restoredEntryRefs: () => [],
    widgetSlugLookup: { findBySlug } as unknown as WidgetSlugLookupPort } });
  await store.read();
  await store.write({ html: `<div data-embed-config='{"type":"widget","slug":"contact-form"}'>x</div>` });
  expect(findBySlug.mock.calls).toEqual([[{ workspaceId: "site", type: "widget", slug: "contact-form" }]]);
  expect((await repo.findById(key))?.bodyHtml).toBe(`<div data-embed-config='{"type":"widget","slug":"contact-form","id":"widget-9"}'>x</div>`);
});

it("a page trashed after read is refused as trashed, not as a concurrent edit, and stays unchanged", async () => {
  const start = { ...post, bodyFormat: "html" as const, bodyHtml: "<p>before</p>" };
  const { store, repo } = setup(start);
  await store.read();
  const trashed = { ...(await repo.findById(key))!, deletedAt: now };
  await repo.save(trashed);
  const write = store.write({ html: "<p>after</p>" });
  await expect(write).rejects.toBeInstanceOf(EntityNotLiveError);
  await expect(write).rejects.not.toBeInstanceOf(PageConcurrentEditError);
  expect((await repo.findById(key))?.bodyHtml).toBe("<p>before</p>");
});

it("a lost compare-and-set is a concurrent edit and records no revision or reference", async () => {
  const start = { ...post, bodyFormat: "html" as const, bodyHtml: "<p>before</p>" };
  const { store, repo, entryRefsRepo } = setup(start);
  await store.read();
  const saveIfVersion = vi.spyOn(repo, "saveIfVersion").mockResolvedValueOnce({ applied: false });
  await expect(store.write({ html: htmlBody })).rejects.toThrow("page 'page' was edited elsewhere since this turn started — re-read and retry");
  expect(saveIfVersion.mock.calls[0]?.[0]).toMatchObject({ ifVersion: 7, record: { version: 8, bodyHtml: htmlBody } });
  expect((await repo.findById(key))?.bodyHtml).toBe("<p>before</p>");
  expect(await repo.listRevisions(scope)).toEqual([]);
  expect(await entryRefsRepo.findBySource({ workspaceId: "site", sourceEntryId: "page" })).toEqual([]);
  expect(store.capturedVersion()).toBe(7);
});

it("converting or reading a missing or trashed page is refused before any write", async () => {
  const { store, repo } = setup({ ...post, deletedAt: before });
  await expect(store.ensureHtmlFormat({ seedHtml: htmlBody })).rejects.toBeInstanceOf(EntityNotLiveError);
  await expect(store.read()).rejects.toBeInstanceOf(EntityNotLiveError);
  expect(await repo.findById(key)).toMatchObject({ bodyFormat: "doc", version: 7 });
  const missing = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId: "site", postId: "gone" }, deps: { repo, clock: { nowMs: () => 0 }, reportUnindexedRef: () => {}, restoredEntryRefs: () => [] } });
  await expect(missing.ensureHtmlFormat({ seedHtml: htmlBody })).rejects.toThrow(new PageNotFoundError("page 'gone' was not found"));
  expect(await repo.listRevisions(scope)).toEqual([]);
});

it("a conversion that loses its compare-and-set is a concurrent edit and leaves the page in its old format", async () => {
  const { store, repo, entryRefsRepo } = setup(post);
  vi.spyOn(repo, "saveIfVersion").mockResolvedValueOnce({ applied: false });
  await expect(store.ensureHtmlFormat({ seedHtml: htmlBody, expectedVersion: 7 }))
    .rejects.toThrow("page 'page' was edited elsewhere while it was being converted to HTML — retry");
  expect(await repo.findById(key)).toMatchObject({ bodyFormat: "doc", bodyHtml: null, version: 7 });
  expect(await entryRefsRepo.findBySource({ workspaceId: "site", sourceEntryId: "page" })).toEqual([]);
  expect(store.capturedVersion()).toBeNull();
});

it("a restore that loses its compare-and-set keeps the newer version and moves no captured version", async () => {
  const { store, repo } = setup({ ...post, bodyFormat: "html", bodyHtml: htmlBody });
  vi.spyOn(repo, "saveIfVersion").mockResolvedValueOnce({ applied: false });
  await expect(store.restore({ inverse: { format: "doc", bodyJson: docBody }, expectedVersion: 7 }))
    .rejects.toThrow("page 'page' changed after this edit was made — the newer version was kept");
  expect(await repo.findById(key)).toMatchObject({ bodyFormat: "html", bodyHtml: htmlBody, version: 7 });
  expect(store.capturedVersion()).toBeNull();
});

it("without a references repo a conversion still lands and records its revisions", async () => {
  const { repo } = setup(post);
  const store = new InMemoryPagesHtmlDocumentStore({ scope, deps: { repo, clock: { nowMs: () => Date.parse(now) }, reportUnindexedRef: () => {}, restoredEntryRefs: () => [] } });
  await store.ensureHtmlFormat({ seedHtml: htmlBody });
  expect(await store.read()).toBe(htmlBody);
  expect((await repo.listRevisions(scope)).map(({ seq, stateJson }) => [seq, stateJson.bodyFormat])).toEqual([[7, "doc"], [8, "html"]]);
});

it("a page that disappears inside the conversion transaction records no revision for it", async () => {
  const { store, repo } = setup(post);
  const findById = repo.findById.bind(repo);
  let reads = 0;
  vi.spyOn(repo, "findById").mockImplementation(async input => (++reads === 1 ? findById(input) : null));
  await store.ensureHtmlFormat({ seedHtml: htmlBody });
  expect(await repo.listRevisions(scope)).toEqual([]);
  expect(store.capturedVersion()).toBe(8);
});
