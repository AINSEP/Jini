import { randomUUID } from 'node:crypto';
import type { ObjectStore } from '@jini-ai/core/object-store';
import { withOwnedKernelTransaction } from '@jini-ai/db/kernel';
import { sql } from 'kysely';
import { OfficeError } from '../../core/errors.js';
import { checkCancellation } from '../../core/files.js';
import type { BlobRef, OfficeAbortSignal, OfficeBlobStore, StagedBlob } from '../../storage.js';
import { officeIo, type OfficeSqliteKernel } from './rows.js';

export async function migrateBlobs(kernel: OfficeSqliteKernel): Promise<void> {
  await kernel.execute(sql`CREATE TABLE IF NOT EXISTS office_blobs (
    key TEXT PRIMARY KEY, stage TEXT NOT NULL UNIQUE, published INTEGER NOT NULL DEFAULT 0
  ) STRICT`);
  await kernel.execute(sql`CREATE TABLE IF NOT EXISTS office_blob_cleanup (
    key TEXT PRIMARY KEY
  ) STRICT`);
}

async function withProviderSignal<T>(
  signal: OfficeAbortSignal | undefined, operation: string, work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  checkCancellation(signal, operation);
  // Translate the universal structural signal to the provider's native AbortSignal.
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const result = await work(controller.signal);
    checkCancellation(signal, operation);
    return result;
  } catch (error) {
    // Providers can report abort as a driver-specific I/O error.
    checkCancellation(signal, operation);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

async function flushCleanup(
  kernel: OfficeSqliteKernel, cleanUnreferenced: (key: string) => Promise<void>,
) {
  return officeIo('blob cleanup', async () => {
    const pending = await kernel.query(sql<{ key: string }>`SELECT key FROM office_blob_cleanup`);
    const failures: unknown[] = [];
    for (const { key } of pending) {
      try {
        await cleanUnreferenced(key);
      } catch (error) {
        // A failure for one object must not prevent the remaining entries from being processed.
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Office could not remove all queued objects.');
  });
}

export function bindSqliteBlobs(kernel: OfficeSqliteKernel, objects: ObjectStore) {
  function transact<T>(work: () => Promise<T>) {
    return withOwnedKernelTransaction({ kernel, work });
  }

  async function queueCleanup(key: string) {
    await kernel.execute(sql`INSERT OR IGNORE INTO office_blob_cleanup(key) VALUES (${key})`);
  }

  async function cleanUnreferenced(key: string) {
    // Hold the publication lock through the reference check and deletion, as in the source cleanup.
    await transact(async () => {
      const [live] = await kernel.query(sql`SELECT 1 FROM office_blobs WHERE key = ${key}`);
      // The durable queue is safe to retry after a provider failure or a failed SQLite commit.
      if (!live) await objects.delete({ key });
      await kernel.execute(sql`DELETE FROM office_blob_cleanup WHERE key = ${key}`);
    });
  }

  async function readPublished(ref: BlobRef, signal?: OfficeAbortSignal) {
    checkCancellation(signal, 'blob read');
    const [blob] = await kernel.query(sql`SELECT 1 FROM office_blobs WHERE key = ${ref} AND published = 1`);
    // The metadata row is the publication boundary, including for providers with public URLs.
    if (!blob) throw new OfficeError('not-found', `Published Office blob "${ref}" was not found.`);
    const bytes = await withProviderSignal(signal, 'blob read',
      providerSignal => objects.get({ key: ref }, { signal: providerSignal }));
    // A missing object behind published metadata is a storage failure.
    if (bytes === null) throw new OfficeError('io-failed', `Office blob "${ref}" has no stored bytes.`);
    return new Uint8Array(bytes);
  }

  async function stage(bytes: Uint8Array, signal?: OfficeAbortSignal) {
    checkCancellation(signal, 'blob staging');
    const snapshot = new Uint8Array(bytes);
    const id = randomUUID();
    const stage = `stage-${id}` as StagedBlob;
    const key = `office/${id}`;
    return officeIo('blob staging', async () => {
      try {
        await withProviderSignal(signal, 'blob staging',
          providerSignal => objects.put({ key, bytes: snapshot }, { signal: providerSignal }));
        await kernel.execute(sql`INSERT INTO office_blobs(key, stage) VALUES (${key}, ${stage})`);
        return stage;
      } catch (error) {
        await queueCleanup(key);
        await cleanUnreferenced(key).catch(() => undefined);
        throw error;
      }
    });
  }

  async function publishStaged(stage: StagedBlob): Promise<BlobRef> {
    const [row] = await kernel.query(sql<{ key: BlobRef }>`
      UPDATE office_blobs SET published = 1 WHERE stage = ${stage} RETURNING key`);
    // An already published stage returns the same key, while a discarded stage has no row.
    if (!row) throw new OfficeError('not-found', `Staged Office blob "${stage}" was not found.`);
    return row.key;
  }

  async function retirePublished(ref: BlobRef) {
    await kernel.execute(sql`DELETE FROM office_blobs WHERE key = ${ref}`);
    await queueCleanup(ref);
  }

  async function discard(stage: StagedBlob) {
    return officeIo('blob discard', async () => {
      const key = await transact(async () => {
        const [row] = await kernel.query(sql<{ key: string }>`
          DELETE FROM office_blobs WHERE stage = ${stage} AND published = 0 RETURNING key`);
        // Discard is idempotent and must preserve bytes already published by the caller.
        if (row) await queueCleanup(row.key);
        return row?.key;
      });
      // A different pending key must not affect this discard.
      if (key) await cleanUnreferenced(key);
    });
  }

  const blobs: OfficeBlobStore = {
    stage,
    discard,
    publish: stage => officeIo('blob publication', () => transact(() => publishStaged(stage))),
    read: (ref, signal) => officeIo('blob read', () => transact(() => readPublished(ref, signal))),
  };

  return { blobs, readPublished, publishStaged, retirePublished, flushCleanup: () => flushCleanup(kernel, cleanUnreferenced) };
}
