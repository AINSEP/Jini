/**
 * @file `BlobStorePort` as a view over the one `ObjectStore` contract (`@jini-ai/core/object-store`).
 *
 * Media keeps its content-addressed port; the bytes go to whichever object-store provider the host
 * selected (local filesystem by default, S3-compatible via a plugin). Storage keys are unchanged —
 * `computeBlobStorageKey` still derives `ws/{workspaceId}/blobs/{sha256[0..1]}/{sha256}` — so
 * switching a site's adapter to this view addresses exactly the keys `asset_blobs.storage_key`
 * already records.
 *
 * `get()` of an absent key throws the same `blob '<key>' was not found` text `InMemoryBlobStore`
 * and the former `S3BlobStore` threw; callers branch on `exists()` first or treat any throw as
 * "unreadable".
 */
import type { ObjectStore } from "@jini-ai/core/object-store";

import { computeBlobStorageKey } from "./blob-key.js";
import { replacesDamagedBlob } from "./blob-repair.js";
import { reportingDiskFull } from "./disk-space.js";
import type { BlobStorePort } from "./ports.js";

/**
 * Wraps `store` as a `BlobStorePort`.
 * @complexity Each call delegates to one object-store call; repairing an incomplete blob takes three.
 */
export function blobStoreFromObjectStore(required: { readonly store: ObjectStore }, _optional: Record<string, never> = {}): BlobStorePort {
  const { store } = required;
  return {
    async resolveStagedWriter(input, options = {}) {
      const writer = await store.resolveStagedWriter?.(input, options);
      if (!writer) return undefined;
      return async ({ workspaceId, sha256, byteLength, openChunks }, optional = {}) => {
        const storageKey = computeBlobStorageKey({ workspaceId, sha256 });
        await writer({ key: storageKey, byteLength, sha256, openChunks }, optional);
        return { storageKey };
      };
    },
    async put(input) {
      const storageKey = computeBlobStorageKey(input);
      await reportingDiskFull({ neededBytes: input.bytes.byteLength, work: () => store.put({ key: storageKey, bytes: input.bytes }) });
      return { storageKey };
    },
    // Content-addressed, so whichever concurrent writer's identical bytes land is correct; the
    // store's `ifAbsent` is the atomic create-only write `BlobStorePort.putIfAbsent` requires.
    async putIfAbsent(input) {
      const storageKey = computeBlobStorageKey(input);
      const neededBytes = input.bytes.byteLength;
      const { written } = await reportingDiskFull({ neededBytes, work: () => store.put({ key: storageKey, bytes: input.bytes }, { ifAbsent: true }) });
      // A repair still reports `written: false`, so no rollback removes a key this call did not create.
      if (!written && await replacesDamagedBlob({ input, storedSize: (await store.head({ key: storageKey }))?.size ?? null })) {
        await reportingDiskFull({ neededBytes, work: () => store.put({ key: storageKey, bytes: input.bytes }) });
      }
      return { storageKey, written };
    },
    async get({ storageKey }) {
      const bytes = await store.get({ key: storageKey });
      if (bytes === null) throw new Error(`blob '${storageKey}' was not found`);
      return bytes;
    },
    async sizeOf({ storageKey }) {
      return (await store.head({ key: storageKey }))?.size ?? null;
    },
    async exists({ storageKey }) {
      return (await store.head({ key: storageKey })) !== null;
    },
    remove({ storageKey }) {
      return store.delete({ key: storageKey });
    },
  };
}
