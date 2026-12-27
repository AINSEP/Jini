import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openNodeSqlite } from '@jini-ai/db/sqlite';
import { withOwnedKernelTransaction } from '@jini-ai/db/kernel';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { createLocalFsObjectStore } from '@jini-ai/platform/object-store';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ArtifactRef } from '../src/export.js';
import { createSqliteOffice, createSqliteUnitOfWork, pruneSqliteOfficeHistory } from '../src/storage/sqlite.js';
import type { OfficeRef } from '../src/storage.js';
import {
  testOfficeArtifactsConformance, testOfficeBlobStoreConformance, testRevisionedStoreConformance,
} from '../src/testing.js';

function connection(path = ':memory:') {
  const source = openNodeSqlite(path);
  onTestFinished(() => {
    // The reopen test explicitly closes its first connection.
    if (source.open) source.close();
  });
  const kernel = sqliteKernel({ source });
  return {
    source,
    kernel: { ...kernel, transact: <T>(work: () => Promise<T>) => withOwnedKernelTransaction({ kernel, work }) },
  };
}

async function objectDirectory() {
  const rootDir = await mkdtemp(join(tmpdir(), 'office-sqlite-'));
  onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
  return rootDir;
}

async function fixture() {
  const rootDir = await objectDirectory();
  const { kernel } = connection();
  return createSqliteOffice({ kernel, objects: createLocalFsObjectStore({ rootDir }) });
}

const runner = { describe, it, expect };
testRevisionedStoreConformance(runner, () =>
  createSqliteUnitOfWork<{ doc: { title: string }; source: string }>(connection().kernel));
testOfficeBlobStoreConformance(runner, async () => (await fixture()).blobs);
testOfficeArtifactsConformance(runner, fixture);

const first = 'artifact-first' as ArtifactRef;
const second = 'artifact-second' as ArtifactRef;

function input(ref: ArtifactRef, value: number, destination: number | null = null) {
  return {
    ref, file: { name: 'export.pdf', mimeType: 'application/pdf', bytes: Uint8Array.of(value) },
    ifMatch: { destination },
  };
}

it('removes all staged objects after a late batch failure and keeps the original bytes', async () => {
  const rootDir = await objectDirectory();
  const { kernel } = connection();
  const { artifacts } = await createSqliteOffice({ kernel, objects: createLocalFsObjectStore({ rootDir }) });
  await artifacts.save(input(first, 1));
  const published = await readdir(join(rootDir, 'office'));

  await expect(artifacts.saveBatch([input(second, 2), input(first, 3)])).rejects.toMatchObject({
    code: 'stale-revision',
  });
  await expect(readdir(join(rootDir, 'office'))).resolves.toEqual(published);
  await expect(artifacts.get(second)).resolves.toBeUndefined();
  await expect(artifacts.read(first)).resolves.toEqual(Uint8Array.of(1));
});

it('reopens rows, history and blobs and retries queued cleanup after a provider failure', async () => {
  const rootDir = await objectDirectory();
  const dbPath = join(rootDir, 'office.sqlite');
  const initial = connection(dbPath);
  const objects = createLocalFsObjectStore({ rootDir });
  let failDelete = true;
  const provider = {
    ...objects,
    delete: async ({ key }: { key: string }) => {
      // Simulate an object provider outage after SQLite commits the replacement.
      if (failDelete) throw new Error('provider timeout');
      await objects.delete({ key });
    },
  };
  const office = await createSqliteOffice({ kernel: initial.kernel, objects: provider });
  const doc = 'opaque\0\ud800' as OfficeRef<'doc'>;
  const work = await createSqliteUnitOfWork<{ doc: { bytes: Uint8Array } }>(initial.kernel);
  await work.store('doc').transact(async tx => {
    const row = { bytes: Uint8Array.of(3) };
    await tx.create(doc, row);
    await tx.appendHistory(doc, { revision: 1, snapshot: row });
  });
  const staged = await office.blobs.stage(Uint8Array.of(4));
  const ref = await office.blobs.publish(staged);
  await office.artifacts.save(input(first, 1));
  await expect(office.artifacts.save(input(first, 2, 1))).resolves.toMatchObject({ revision: 2 });
  await expect(readdir(join(rootDir, 'office'))).resolves.toHaveLength(3);
  await expect(office.flushCleanup()).rejects.toMatchObject({ code: 'io-failed' });
  initial.source.close();

  failDelete = false;
  const reopened = connection(dbPath);
  const stored = await createSqliteOffice({ kernel: reopened.kernel, objects: provider });
  await stored.flushCleanup();
  await expect(readdir(join(rootDir, 'office'))).resolves.toHaveLength(2);
  await expect(stored.blobs.publish(staged)).resolves.toBe(ref);
  await expect(stored.blobs.read(ref)).resolves.toEqual(Uint8Array.of(4));
  await expect(stored.artifacts.read(first)).resolves.toEqual(Uint8Array.of(2));
  const reopenedDocs = (await createSqliteUnitOfWork<{ doc: { bytes: Uint8Array } }>(reopened.kernel)).store('doc');
  await expect(reopenedDocs.read(doc)).resolves.toMatchObject({ ref: doc, row: { bytes: Uint8Array.of(3) } });
  await expect(reopenedDocs.transact(tx => tx.readHistory(doc))).resolves.toEqual([
    { revision: 1, snapshot: { bytes: Uint8Array.of(3) } },
  ]);
});

it('permanently deletes a row with its history at the current revision', async () => {
  const work = await createSqliteUnitOfWork<{ doc: string }>(connection().kernel);
  const docs = work.store('doc');
  const ref = 'gone' as OfficeRef<'doc'>;
  await docs.transact(async tx => {
    await tx.create(ref, 'text');
    await tx.appendHistory(ref, { revision: 1, snapshot: 'text' });
  });
  await expect(docs.transact(tx => tx.delete!(ref, 2))).rejects.toMatchObject({ code: 'stale-revision' });
  await docs.transact(tx => tx.delete!(ref, 1));
  await expect(docs.read(ref)).resolves.toBeUndefined();
  await expect(docs.transact(tx => tx.readHistory(ref))).resolves.toEqual([]);
});

it('checks the CAS update count even for simultaneous writes enlisted in one transaction', async () => {
  const work = await createSqliteUnitOfWork<{ doc: string }>(connection().kernel);
  const docs = work.store('doc');
  const doc = 'same-transaction' as OfficeRef<'doc'>;
  await docs.transact(async tx => {
    await tx.create(doc, 'original');
    const writes = await Promise.allSettled([
      tx.compareAndSwap(doc, 1, 'first'),
      tx.compareAndSwap(doc, 1, 'second'),
    ]);
    expect(writes).toMatchObject([
      { status: 'fulfilled', value: { revision: 2, row: 'first' } },
      { status: 'rejected', reason: { code: 'stale-revision' } },
    ]);
  });
  await expect(docs.read(doc)).resolves.toMatchObject({ revision: 2, row: 'first' });
});


it('prunes only reviewed versions and refuses to use an approval for a changed document', async () => {
  const { kernel } = connection();
  const { store } = await createSqliteUnitOfWork<{ doc: { title: string } }>(kernel);
  const docs = store('doc');
  const ref = 'history-doc' as OfficeRef<'doc'>;
  const snapshot = { title: 'Saved' };
  await docs.transact(async tx => {
    await tx.create(ref, snapshot);
    await tx.appendHistory(ref, { revision: 1, snapshot, savedAt: 1 });
    await tx.compareAndSwap(ref, 1, snapshot);
    await tx.appendHistory(ref, { revision: 2, snapshot, savedAt: 2, name: 'Keep' });
    await tx.compareAndSwap(ref, 2, snapshot);
    await tx.appendHistory(ref, { revision: 3, snapshot, savedAt: 3 });
  });
  const selection = { entity: 'doc', ref, expectedRevision: 3, now: 1000,
    policy: { fullDays: 0, dailyDays: 0, newest: 1 }, protectedRevisions: new Set<number>() };
  const list = () => docs.transact(tx => tx.readHistory(ref));
  const decline = vi.fn(async () => false);
  await expect(pruneSqliteOfficeHistory({ kernel, selection, approve: decline })).resolves.toEqual({ removed: 0 });
  expect(decline).toHaveBeenCalledWith({ entity: 'doc', ref, revisions: [1] });
  expect(await list()).toHaveLength(3);
  await expect(pruneSqliteOfficeHistory({ kernel, selection, approve: async () => {
    await docs.transact(tx => tx.compareAndSwap(ref, 3, { title: 'Updated' }));
    return true;
  } })).rejects.toMatchObject({ code: 'stale-revision' });
  expect(await list()).toHaveLength(3);
  await expect(pruneSqliteOfficeHistory({
    kernel, selection: { ...selection, expectedRevision: 4 }, approve: async () => true,
  })).resolves.toEqual({ removed: 1 });
  expect((await list()).map(row => row.revision)).toEqual([2, 3]);
  expect(await docs.read(ref)).toMatchObject({ revision: 4, row: { title: 'Updated' } });
});
