import type { FileDelivery, OfficeFile } from '../export.js';
import { OfficeError } from '../core/errors.js';
import type { BlobRef, OfficeAbortSignal, OfficeBlobStore, StagedBlob } from '../storage.js';
import { snapshot } from './rows.js';

export function checkCancellation(signal: OfficeAbortSignal | undefined, operation: string): void {
  // Check before taking a byte snapshot or changing staged state.
  if (signal?.aborted) {
    throw new OfficeError('cancelled', `Office ${operation} was cancelled.`);
  }
}

export function createMemoryBlobStore(): OfficeBlobStore {
  // Scope the fixture's opaque refs to this store without process-wide mutable state.
  const namespace = globalThis.crypto.getRandomValues(new Uint32Array(4)).join('-');
  let nextBlob = 0;
  const staging = new Map<StagedBlob, Uint8Array>();
  const published = new Map<BlobRef, Uint8Array>();
  return {
    async read(ref, signal) {
      checkCancellation(signal, 'blob read');
      const bytes = published.get(ref);
      // Staged or discarded bytes cannot be read as published content.
      if (!bytes) throw new OfficeError('not-found', `Published Office blob "${ref}" was not found.`);
      return snapshot(bytes);
    },
    async stage(bytes, signal) {
      checkCancellation(signal, 'blob staging');
      nextBlob += 1;
      const ref = `fixture-blob-${namespace}-${nextBlob}` as StagedBlob;
      staging.set(ref, new Uint8Array(bytes));
      return ref;
    },
    async publish(staged) {
      const ref = `published-${staged}` as BlobRef;
      // A publish retry returns the original blob without copying or republishing it.
      if (published.has(ref)) return ref;
      const bytes = staging.get(staged);
      // A discarded stage has no bytes left to publish.
      if (!bytes) throw new OfficeError('not-found', `Staged Office blob "${staged}" was not found.`);
      published.set(ref, bytes);
      staging.delete(staged);
      return ref;
    },
    async discard(staged) {
      staging.delete(staged);
    },
  };
}

export function copyFile(file: OfficeFile): OfficeFile {
  // Structured cloning alone retains shared backing memory for SharedArrayBuffer views.
  return { ...file, bytes: new Uint8Array(file.bytes) };
}

export interface MemoryFileDelivery extends FileDelivery {
  readonly downloads: readonly OfficeFile[];
}

export function createMemoryFileDelivery(): MemoryFileDelivery {
  const files: OfficeFile[] = [];
  return {
    get downloads() {
      return snapshot(files);
    },
    async download(file, signal) {
      checkCancellation(signal, 'file delivery');
      files.push(copyFile(file));
    },
  };
}
