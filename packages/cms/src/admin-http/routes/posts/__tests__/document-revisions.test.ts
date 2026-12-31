import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import { createPost } from "../../../../posts/post-create.js";
import { listPostDocumentRevisions, restorePostDocumentRevision, updatePost } from "../../../../posts/post-update.js";
import { postClock, postRepo, recordingPostOutbox } from "../../../../posts/__tests__/post-coverage.fixture.js";
import { postDocumentHistoryRoute } from "../get-by-id.js";
import { postDocumentRestoreRoute } from "../update.js";
import { gatewayFixture, postErrors, PRINCIPAL, WORKSPACE_ID } from "./content-write-fakes.js";

function services() {
  const repo = postRepo();
  const { outbox } = recordingPostOutbox();
  return {
    repo, outbox, clock: postClock, reservedSegments: new Set<string>(), isDeepStrictEqual,
    postPublicPath: ({ slug }: { slug: string }) => `/posts/${slug}`,
  };
}

it("checks read and edit permission before revealing any history", async () => {
  const listDocumentRevisions = vi.fn(async () => []);
  const authorize = vi.fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("History requires edit permission"));

  await expect(postDocumentHistoryRoute.handle({
    input: { postId: "post" }, context: PRINCIPAL, authorize,
    deps: { workspaceId: WORKSPACE_ID, listDocumentRevisions },
  })).rejects.toThrow("History requires edit permission");
  expect(authorize.mock.calls).toEqual([
    [{ permission: "content.read", entityType: "post" }, { entityId: "post" }],
    [{ permission: "content.write", entityType: "post" }, { entityId: "post" }],
  ]);
  expect(listDocumentRevisions).not.toHaveBeenCalled();
});

it("reads private history and restores through the command gateway", async () => {
  const revisionUpdates = services();
  const { repo } = revisionUpdates;
  const workspaceId = WORKSPACE_ID;
  const id = "post";
  const { post, revisionId } = await createPost({ deps: revisionUpdates, input: { workspaceId, id, title: "Earlier" } });
  await updatePost({ deps: revisionUpdates, input: {
    workspaceId, id, title: "Current", slug: post.slug, bodyJson: post.bodyJson, status: "draft", expectedVersion: post.version,
  } });
  const history = await postDocumentHistoryRoute.handle({
    input: { postId: id }, context: PRINCIPAL,
    deps: { workspaceId, listDocumentRevisions: input => listPostDocumentRevisions({ repo, ...input }) },
    authorize: async () => {},
  });
  expect(history).toMatchObject({ ok: true, value: {
    headers: { "Cache-Control": "private, no-store" },
    body: { revisions: expect.arrayContaining([expect.objectContaining({ id: revisionId, document: { title: "Earlier", bodyJson: post.bodyJson } })]) },
  } });

  const gateway = gatewayFixture();
  const deps = {
    ...gateway.base, postErrors, rejectPluginHookFailure: () => {},
    restoreDocumentRevision: (input: Parameters<typeof restorePostDocumentRevision>[0]["input"]) =>
      restorePostDocumentRevision({ deps: revisionUpdates, input }),
    findEntry: (input: { workspaceId: string; id: string }) => repo.findById(input),
    updateInverse: () => null, restoreEntry: async () => {},
  };
  const result = await postDocumentRestoreRoute.handle({
    input: { postId: id, revisionId, body: { expectedVersion: post.version + 1 }, idempotencyKey: undefined },
    deps, context: PRINCIPAL, authorize: async () => {},
  });
  expect(postDocumentRestoreRoute.requireSameOrigin).toBe(true);
  expect(result).toMatchObject({ ok: true, value: { body: { serialized: { title: "Earlier", version: post.version + 2 } } } });
  expect(gateway.authCalls).toEqual([{ principalId: PRINCIPAL.id, workspaceId, entityType: "post", entityId: id, permission: "content.write" }]);
  expect(gateway.drains).toEqual([1]);
  expect(await repo.listRevisions({ workspaceId, postId: id })).toEqual(expect.arrayContaining([
    expect.objectContaining({ op: "restore", restoredFrom: revisionId }),
  ]));
});

it("lists and reads a version with the same editorial grants and private caching", async () => {
  const { postVersionsRoute, postVersionRoute } = await import("../get-by-id.js");
  const deps = services();
  const workspaceId = WORKSPACE_ID;
  const { post, revisionId } = await createPost({ deps, input: { workspaceId, id: "article", title: "Title" } });
  const authorize = vi.fn(async () => {});
  const args = { context: PRINCIPAL, deps: { workspaceId, repo: deps.repo }, authorize };
  const listed = await postVersionsRoute.handle({ ...args, input: { postId: post.id } });
  expect(listed).toMatchObject({ ok: true, value: { body: { items: [{ id: revisionId }] } } });
  const read = await postVersionRoute.handle({ ...args, input: { postId: post.id, revisionId, compareWith: revisionId } });
  expect(read).toMatchObject({ ok: true, value: { headers: { "Cache-Control": "private, no-store" }, body: {
    revision: { id: revisionId }, differences: [],
  } } });
  expect(authorize).toHaveBeenCalledTimes(4);
});
