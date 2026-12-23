import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { test } from "vitest";

import type { BlobStorePort } from "../ports.js";
import { InMemoryBlobStore } from "../blob-store.memory.js";
import { LocalFsBlobStore } from "../blob-store.fs.js";
import { computeBlobStorageKey } from "../blob-key.js";
import { blobStoreFromObjectStore } from "../blob-store.object-store.js";
import { createLocalFsObjectStore } from "@jini-ai/platform/object-store";

/**
 * One contract exercised against both `BlobStorePort` adapters (port/adapter
 * rule-of-two: the two adapters must be interchangeable from a caller's point
 * of view). Mirrors the "same test, two adapters" shape used to demonstrate
 * real rule-of-two swappability elsewhere in this repo (e.g. repo ports).
 */
async function exerciseContract(store: BlobStorePort, label: string) {
  const workspaceId = "workspace-contract";
  const sha256 = "a".repeat(64);
  const bytes = new TextEncoder().encode(`${label}-content`);

  const before = await store.exists({ storageKey: computeBlobStorageKey({ workspaceId, sha256 }) });
  assert.equal(before, false, `${label}: should not exist before put`);
  assert.equal(await store.sizeOf!({ storageKey: computeBlobStorageKey({ workspaceId, sha256 }) }), null);

  const { storageKey } = await store.put({ workspaceId, sha256, bytes });
  assert.equal(storageKey, computeBlobStorageKey({ workspaceId, sha256 }), `${label}: storage key shape`);

  const exists = await store.exists({ storageKey });
  assert.equal(exists, true, `${label}: should exist after put`);
  assert.equal(await store.sizeOf!({ storageKey }), bytes.byteLength, `${label}: exact original byte size`);

  const read = await store.get({ storageKey });
  assert.deepEqual(new Uint8Array(read), bytes, `${label}: round-tripped bytes match`);

  await store.remove({ storageKey });
  const afterRemove = await store.exists({ storageKey });
  assert.equal(afterRemove, false, `${label}: should not exist after remove`);
  assert.equal(await store.sizeOf!({ storageKey }), null, `${label}: removed blobs have no size`);

  // Removing an already-absent key is idempotent, not an error.
  await store.remove({ storageKey });
}

/**
 * `putIfAbsent`'s create-only contract, exercised against both adapters — the property
 * `hydrateBlobStoreFromSeed()` (host-side) depends on to close its check-then-overwrite race: a second
 * `putIfAbsent` for an already-occupied key must report `written: false` AND must leave the
 * FIRST writer's bytes untouched, never silently replace them with the second caller's bytes.
 */
async function exercisePutIfAbsentContract(store: BlobStorePort, label: string) {
  const workspaceId = "workspace-put-if-absent";
  const sha256 = "b".repeat(64);
  const storageKey = computeBlobStorageKey({ workspaceId, sha256 });
  const firstBytes = new TextEncoder().encode(`${label}-first-writer`);
  const secondBytes = new TextEncoder().encode(`${label}-second-writer`);

  const first = await store.putIfAbsent({ workspaceId, sha256, bytes: firstBytes });
  assert.equal(first.written, true, `${label}: first putIfAbsent for a fresh key must write`);
  assert.equal(first.storageKey, storageKey, `${label}: putIfAbsent storage key shape`);

  const second = await store.putIfAbsent({ workspaceId, sha256, bytes: secondBytes });
  assert.equal(second.written, false, `${label}: putIfAbsent for an occupied key must report written: false`);

  const stored = await store.get({ storageKey });
  assert.deepEqual(
    new Uint8Array(stored),
    firstBytes,
    `${label}: the first writer's bytes must survive a second putIfAbsent untouched`
  );

  await store.remove({ storageKey });
}

test("InMemoryBlobStore satisfies the BlobStorePort contract", async () => {
  await exerciseContract(new InMemoryBlobStore(), "memory");
});

test("LocalFsBlobStore satisfies the BlobStorePort contract", async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), "media-blobstore-"));
  t.onTestFinished(() => rm(rootDir, { recursive: true, force: true }));

  await exerciseContract(new LocalFsBlobStore({ rootDir }), "fs");
});

test("InMemoryBlobStore.putIfAbsent satisfies the create-only contract", async () => {
  await exercisePutIfAbsentContract(new InMemoryBlobStore(), "memory");
});

test("LocalFsBlobStore.putIfAbsent satisfies the create-only contract", async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), "media-blobstore-put-if-absent-"));
  t.onTestFinished(() => rm(rootDir, { recursive: true, force: true }));

  await exercisePutIfAbsentContract(new LocalFsBlobStore({ rootDir }), "fs");
});

test("LocalFsBlobStore.exists() surfaces a non-ENOENT stat failure instead of collapsing it into false", async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), "media-blobstore-exists-error-"));
  t.onTestFinished(() => rm(rootDir, { recursive: true, force: true }));

  // Make the "ws" path segment a plain FILE, not a directory, so stat() on any storage key
  // beneath it fails with ENOTDIR — a real, deterministic filesystem error distinct from "the
  // object is missing" (ENOENT), without depending on OS permission enforcement (unreliable when
  // tests run as root).
  await writeFile(join(rootDir, "ws"), "not a directory");

  const store = new LocalFsBlobStore({ rootDir });
  await assert.rejects(() => store.exists({ storageKey: "ws/ws-1/blobs/ab/abcd1234" }), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.equal((err as NodeJS.ErrnoException).code, "ENOTDIR");
    return true;
  });
});

test("computeBlobStorageKey shards by the first two hex chars of the hash", () => {
  const key = computeBlobStorageKey({ workspaceId: "ws-1", sha256: "abcd1234" });
  assert.equal(key, "ws/ws-1/blobs/ab/abcd1234");
});

test("LocalFsBlobStore.sizeOf caches immutable keys, invalidates writes/removal, and retries missing files", async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), "media-blobstore-size-"));
  t.onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
  const store = new LocalFsBlobStore({ rootDir });
  const input = { workspaceId: "size-cache", sha256: "c".repeat(64), bytes: new Uint8Array(13) };
  const storageKey = computeBlobStorageKey(input);
  assert.equal(await store.sizeOf({ storageKey }), null);
  await store.put(input);
  assert.deepEqual(await Promise.all([store.sizeOf({ storageKey }), store.sizeOf({ storageKey })]), [13, 13]);
  // Out-of-band mutation deliberately violates content addressing to prove the second lookup
  // is memoized. Supported adapter writes/removal below must invalidate that memo.
  await writeFile(join(rootDir, storageKey), new Uint8Array(21));
  assert.equal(await store.sizeOf({ storageKey }), 13);
  await store.put({ ...input, bytes: new Uint8Array(0) });
  assert.equal(await store.sizeOf({ storageKey }), 0);
  await store.remove({ storageKey });
  assert.equal(await store.sizeOf({ storageKey }), null);
  await store.putIfAbsent(input);
  assert.equal(await store.sizeOf({ storageKey }), 13);
});

test("LocalFsBlobStore.sizeOf rethrows non-missing stat failures without caching them", async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), "media-blobstore-size-error-"));
  t.onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
  await writeFile(join(rootDir, "ws"), "not a directory");
  const store = new LocalFsBlobStore({ rootDir });
  const storageKey = "ws/retry/blobs/ab/abcd";
  await assert.rejects(store.sizeOf({ storageKey }), { code: "ENOTDIR" });
  await rm(join(rootDir, "ws"));
  assert.equal(await store.sizeOf({ storageKey }), null);
});

test("InMemoryBlobStore.sizeOf distinguishes empty blobs from absent blobs", async () => {
  const store = new InMemoryBlobStore();
  const { storageKey } = await store.put({ workspaceId: "empty", sha256: "d".repeat(64), bytes: new Uint8Array(0) });
  assert.equal(await store.sizeOf({ storageKey }), 0);
});

test("InMemoryBlobStore.get rejects a key it never stored instead of returning empty bytes", async () => {
  await assert.rejects(new InMemoryBlobStore().get({ storageKey: "ws/ws-1/blobs/ab/missing" }), /blob 'ws\/ws-1\/blobs\/ab\/missing' was not found/);
});

test("LocalFsBlobStore.putIfAbsent surfaces a write failure other than EEXIST instead of reporting written: false", async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), "media-blobstore-put-if-absent-error-"));
  t.onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
  const store = new LocalFsBlobStore({ rootDir });
  // A file name longer than the filesystem's 255-byte component limit fails the write itself
  // (ENAMETOOLONG) after the shard directory was created — a real error that is not "already exists".
  const sha256 = "c".repeat(300);
  await assert.rejects(store.putIfAbsent({ workspaceId: "ws-1", sha256, bytes: new Uint8Array([1]) }), (err: unknown) => {
    assert.equal((err as NodeJS.ErrnoException).code, "ENAMETOOLONG");
    return true;
  });
});

const adapters: [string, (rootDir: string) => BlobStorePort][] = [
  ["fs", rootDir => new LocalFsBlobStore({ rootDir })],
  ["object store", rootDir => blobStoreFromObjectStore({ store: createLocalFsObjectStore({ rootDir }) })],
];

test.each(adapters)("%s putIfAbsent repairs a short file, but only with bytes that match its hash", async (_name, create) => {
  const rootDir = await mkdtemp(join(tmpdir(), "media-blobstore-repair-"));
  const store = create(rootDir);
  const bytes = new TextEncoder().encode("the whole file");
  const input = { workspaceId: "repair", sha256: createHash("sha256").update(bytes).digest("hex"), bytes };
  const { storageKey } = await store.put(input);
  await writeFile(join(rootDir, storageKey), bytes.slice(0, 3));
  assert.equal(await store.sizeOf!({ storageKey }), 3);

  await store.putIfAbsent({ ...input, bytes: new Uint8Array([1]) });
  assert.equal((await store.get({ storageKey })).byteLength, 3);
  assert.equal((await store.putIfAbsent(input)).written, false);
  assert.deepEqual(new Uint8Array(await store.get({ storageKey })), bytes);
  assert.equal(await store.sizeOf!({ storageKey }), bytes.byteLength);
  await rm(rootDir, { recursive: true, force: true });
});

test.each(adapters)("%s concurrent putIfAbsent calls create the blob once and leave no temporary file", async (_name, create) => {
  const rootDir = await mkdtemp(join(tmpdir(), "media-blobstore-concurrent-"));
  const store = create(rootDir);
  const input = { workspaceId: "concurrent", sha256: "e".repeat(64), bytes: new Uint8Array([1, 2, 3]) };
  const results = await Promise.all([store.putIfAbsent(input), store.putIfAbsent(input)]);
  assert.equal(results.filter(result => result.written).length, 1);
  assert.deepEqual(await readdir(join(rootDir, "ws/concurrent/blobs/ee")), [input.sha256]);
  await rm(rootDir, { recursive: true, force: true });
});
