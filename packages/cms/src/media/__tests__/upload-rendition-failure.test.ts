import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";

import { InMemoryBlobStore } from "../blob-store.memory.js";
import { uploadMedia, uploadStagedVideo } from "../media-service.js";
import { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryMediaRepo } from "../repo.memory.js";
import { isoBmffVideoBytes } from "./iso-bmff-fixture.js";

const workspaceId = "workspace-1";
const diskFull = new Error("rendition row refused");

/** In-memory library whose next original-rendition save can be made to fail. */
function library() {
  let count = 0;
  const state = { refuseRendition: false };
  const renditionRepo = new InMemoryAssetRenditionRepo({});
  const save = renditionRepo.save.bind(renditionRepo);
  renditionRepo.save = async (row) => { if (state.refuseRendition) throw diskFull; await save(row); };
  const deps = {
    createHash, clock: { nowMs: () => Date.parse("2026-07-10T00:00:00.000Z") }, idGen: { newId: () => `id-${(count += 1)}` },
    mediaRepo: new InMemoryMediaRepo({}), blobRepo: new InMemoryAssetBlobRepo({}), renditionRepo, blobStore: new InMemoryBlobStore(),
  };
  const upload = (filename: string) => uploadMedia({ deps, input: { workspaceId, bytes: new TextEncoder().encode("same bytes"), filename, contentType: "image/png", createdByPrincipal: "owner" } });
  return { deps, state, upload };
}

test("an upload whose file entry cannot be saved leaves no library item behind", { timeout: 2000 }, async () => {
  const { deps, state, upload } = library();
  state.refuseRendition = true;
  await assert.rejects(upload("cat.png"), (error) => error === diskFull);
  assert.deepEqual(await deps.mediaRepo.list({ workspaceId }), []);
  // Nothing uses the bytes now, so the ordinary cleanup pass may collect them after its grace period.
  assert.deepEqual((await deps.blobRepo.list({ workspaceId })).map((blob) => blob.status), ["tombstoned"]);
  state.refuseRendition = false;
  const { media } = await upload("cat.png");
  assert.equal(media.slug, "cat");
  assert.equal((await deps.renditionRepo.listByAsset({ workspaceId, assetId: media.id })).length, 1);
});

test("a failed duplicate upload leaves the other item, its file entry and the shared bytes alone", async () => {
  const { deps, state, upload } = library();
  const { media } = await upload("first.png");
  state.refuseRendition = true;
  await assert.rejects(upload("second.png"), (error) => error === diskFull);
  assert.deepEqual((await deps.mediaRepo.list({ workspaceId })).map((row) => row.id), [media.id]);
  const [blob] = await deps.blobRepo.list({ workspaceId });
  assert.equal(blob?.status, "active");
  assert.equal((await deps.renditionRepo.listByAsset({ workspaceId, assetId: media.id })).length, 1);
  assert.equal(new TextDecoder().decode(await deps.blobStore.get({ storageKey: blob!.storageKey })), "same bytes");
});

test("bytes the host still uses elsewhere are not marked for collection by a failed upload", async () => {
  const { deps, state } = library();
  state.refuseRendition = true;
  const input = { workspaceId, bytes: new TextEncoder().encode("same bytes"), filename: "a.png", contentType: "image/png", createdByPrincipal: "owner" };
  await assert.rejects(uploadMedia({ deps: { ...deps, referenceProbes: { hasRetainedSnapshot: async () => true } }, input }));
  assert.equal((await deps.blobRepo.list({ workspaceId }))[0]?.status, "active");
});

test("when undoing the item also fails, both failures are reported", async () => {
  const { deps, state, upload } = library();
  state.refuseRendition = true;
  const undoFailure = new Error("remove refused");
  deps.mediaRepo.remove = async () => { throw undoFailure; };
  await assert.rejects(upload("cat.png"), (error) => error instanceof AggregateError && error.errors[0] === diskFull && error.errors[1] === undoFailure);
});

test("a staged video upload is undone the same way", async () => {
  const { deps, state } = library();
  state.refuseRendition = true;
  const bytes = isoBmffVideoBytes("isom");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const blobStore = Object.assign(deps.blobStore, { resolveStagedWriter: async () => async () => deps.blobStore.put({ workspaceId, sha256, bytes }) });
  await assert.rejects(uploadStagedVideo({ deps: { ...deps, blobStore }, input: { workspaceId, filename: "a.mp4", contentType: "video/mp4", createdByPrincipal: "owner",
    staged: { sha256, byteLength: bytes.byteLength, contentType: "video/mp4", openChunks: async function* () { yield bytes; } } as never } }), (error) => error === diskFull);
  assert.deepEqual(await deps.mediaRepo.list({ workspaceId }), []);
});
