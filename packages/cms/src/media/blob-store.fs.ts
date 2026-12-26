/**
 * @file Local-filesystem `BlobStorePort` adapter (port/adapter rule-of-two "one
 * being built now" half; the `uploads/` convention).
 *
 * Purpose:
 * Writes/reads blob bytes under a configurable root directory, keyed by
 * `computeBlobStorageKey` (`blob-key.ts`). A host wires this in for its real
 * running server; the in-memory adapter (`blob-store.memory.ts`) is what
 * hermetic tests and a default dev composition use instead.
 *
 * Deliberately NOT built: the S3 adapter (deferred), the presign
 * surface, per-generation storage epochs (see `blob-key.ts` file header).
 */
import { mkdir, readFile, rm, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkStorageSpace } from "@jini-ai/core/primitives/errors";

import type { BlobStorePort, PutBlobInput } from "./ports.js";
import { computeBlobStorageKey } from "./blob-key.js";
import { createBlobFile, replaceBlobFile } from "./blob-file-write.js";
import { replacesDamagedBlob } from "./blob-repair.js";
import { reportingDiskFull } from "./disk-space.js";
import { removeStaleBlobTemporaries } from "./blob-temporaries.js";

const MAX_CACHED_BLOB_SIZES = 4096;

export interface LocalFsBlobStoreDeps {
  /** Root directory blob storage keys are resolved relative to. */
  rootDir: string;
}

export class LocalFsBlobStore implements BlobStorePort {
  private readonly rootDir: string;
  /** Settles when the opening sweep of crash leftovers ends. It never rejects, and the store is
   * usable before it does. */
  readonly staleTemporariesRemoved: Promise<void>;
  // Storage keys include workspace + content hash: immutable bytes make successful sizes
  // reusable for this process. Promises coalesce concurrent reads of the same hash as well.
  // FIFO eviction bounds how many keys this process retains.
  private readonly sizesByKey = new Map<string, Promise<number | null>>();

  constructor(deps: LocalFsBlobStoreDeps) {
    this.rootDir = deps.rootDir;
    this.staleTemporariesRemoved = removeStaleBlobTemporaries({ rootDir: deps.rootDir });
  }

  private resolvePath(storageKey: string): string {
    return join(this.rootDir, storageKey);
  }

  private reportingDiskFull<T>(input: PutBlobInput, work: () => Promise<T>): Promise<T> {
    const neededBytes = input.bytes.byteLength;
    return reportingDiskFull({ neededBytes, work }, {
      freeBytes: async () => (await checkStorageSpace({ requiredBytes: neededBytes, probe: () => statfs(this.rootDir) })).freeBytes,
    });
  }

  async put(input: PutBlobInput): Promise<{ storageKey: string }> {
    const storageKey = computeBlobStorageKey(input);
    const path = this.resolvePath(storageKey);
    await this.reportingDiskFull(input, async () => {
      await mkdir(dirname(path), { recursive: true });
      // Replaces by rename, so a failed write cannot destroy the file already there.
      await replaceBlobFile({ filePath: path, content: input.bytes });
    });
    this.sizesByKey.delete(storageKey);
    return { storageKey };
  }

  /**
   * Create-only is kernel-enforced (`link`, or `"wx"` without hard links), not this method's own
   * logic: of two concurrent writers of one key exactly one creates it, with no window between
   * "check" and "write". The bytes are complete before the key appears, so a write that fails
   * partway (disk full) leaves no partial file to block every retry.
   *
   * @complexity O(1) syscalls beyond the write itself.
   */
  async putIfAbsent(input: PutBlobInput): Promise<{ storageKey: string; written: boolean }> {
    const storageKey = computeBlobStorageKey(input);
    const path = this.resolvePath(storageKey);
    const { created } = await this.reportingDiskFull(input, async () => {
      await mkdir(dirname(path), { recursive: true });
      return createBlobFile({ filePath: path, content: input.bytes });
    });
    // Also drops a size cached while the file was short.
    this.sizesByKey.delete(storageKey);
    // A repair still reports `written: false`, so no rollback removes a key this call did not create.
    if (!created && await replacesDamagedBlob({ input, storedSize: await this.sizeOf({ storageKey }) })) await this.put(input);
    return { storageKey, written: created };
  }

  async get(input: { storageKey: string }): Promise<Uint8Array> {
    return readFile(this.resolvePath(input.storageKey));
  }

  sizeOf({ storageKey }: { storageKey: string }, _optional: Record<string, never> = {}): Promise<number | null> {
    const cached = this.sizesByKey.get(storageKey);
    if (cached) return cached;
    const pending = stat(this.resolvePath(storageKey)).then((info) => info.size).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return null;
      throw err;
    });
    this.sizesByKey.set(storageKey, pending);
    if (this.sizesByKey.size > MAX_CACHED_BLOB_SIZES) {
      const oldest = this.sizesByKey.keys().next();
      if (!oldest.done) this.sizesByKey.delete(oldest.value);
    }
    // Missing/restored blobs and transient failures must be retried. Identity guards prevent
    // an older stat from clearing a newer entry after a write/remove invalidated the cache.
    void pending.then((size) => {
      if (size === null && this.sizesByKey.get(storageKey) === pending) this.sizesByKey.delete(storageKey);
    }, () => {
      if (this.sizesByKey.get(storageKey) === pending) this.sizesByKey.delete(storageKey);
    });
    return pending;
  }

  /**
   * `ENOENT` (the path genuinely does not exist) resolves to `false`. Any other `stat()` failure
   * (`EACCES` permission denied, `ENOTDIR`, `EIO`, ...) is rethrown raw — same "catch the one
   * known code, rethrow everything else" shape
   * `createBlobFile`'s `EEXIST` handling uses — instead of collapsing into `false`: a caller branching on `exists()` must not
   * mistake "this stat failed" for "the object was deleted".
   */
  async exists(input: { storageKey: string }): Promise<boolean> {
    try {
      await stat(this.resolvePath(input.storageKey));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return false;
      }
      throw err;
    }
  }

  async remove(input: { storageKey: string }): Promise<void> {
    await rm(this.resolvePath(input.storageKey), { force: true });
    this.sizesByKey.delete(input.storageKey);
  }
}
