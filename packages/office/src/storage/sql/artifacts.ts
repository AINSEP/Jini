import type { OfficeAbortSignal } from '../../storage.js';
import type { Artifact, ArtifactRef, ArtifactWrite, OfficeArtifacts } from '../../export.js';
import { checkCancellation, copyFile } from '../../core/files.js';
import { matchRevision, requireRow, snapshot } from '../../core/rows.js';
import { matchSource, requireLive } from '../../core/artifacts.js';
import type { BlobRef, RevisionedTransaction, StagedBlob, Versioned } from '../../storage.js';
import type { bindSqliteBlobs } from './blobs.js';
import { officeIo, type SqliteUnitOfWork } from './rows.js';

type ArtifactRow = Omit<Artifact, 'ref' | 'revision' | 'trashed'> & { blob: BlobRef };

export type SqliteOfficeRows<Content> = { artifact: ArtifactRow; source: Content };

type ArtifactVersion = Versioned<ArtifactRow, ArtifactRef>;
type StagedWrite = Omit<ArtifactWrite, 'file'> & Pick<ArtifactRow, 'name' | 'mimeType'> & { staged: StagedBlob };

function toArtifact({ ref, revision, trashed, row: { blob: _blob, ...metadata } }: ArtifactVersion): Artifact {
  return { ref, revision, trashed, ...metadata };
}

type BlobStorage = ReturnType<typeof bindSqliteBlobs>;

async function publish<Content>(
  tx: RevisionedTransaction<ArtifactRow, ArtifactRef>,
  sources: Parameters<typeof matchSource<Content>>[0],
  blobs: BlobStorage,
  { ref, staged, name, mimeType, ifMatch, links }: StagedWrite,
): Promise<Artifact> {
  const source = await matchSource(sources, ifMatch.source);
  const current = await tx.read(ref);
  matchRevision(ref, ifMatch.destination, current?.revision ?? null);
  // A tombstone still references bytes for restore. Only a live replacement retires the old bytes.
  if (current) requireLive(current);
  const blob = await blobs.publishStaged(staged);
  const row: ArtifactRow = { name, mimeType, blob, shared: current?.row.shared ?? false,
    ...source !== undefined && { source }, ...links && { links } };
  // The source, metadata, links, blob publication and cleanup intent share the same transaction.
  if (current) {
    const saved = await tx.compareAndSwap(ref, current.revision, row);
    await blobs.retirePublished(current.row.blob);
    return toArtifact(saved);
  }
  return toArtifact(await tx.create(ref, row));
}

export function bindSqliteArtifacts<Content>(
  work: SqliteUnitOfWork<SqliteOfficeRows<Content>>, blobs: BlobStorage,
): OfficeArtifacts {
  const store = work.store('artifact');

  async function saveBatch(inputs: readonly ArtifactWrite[], signal?: OfficeAbortSignal) {
    checkCancellation(signal, 'artifact publication');
    // Snapshot every input before awaiting I/O so later items cannot be mutated during staging.
    const copies = inputs.map(({ file, ...input }) => ({ ...snapshot(input), file: copyFile(file) }));
    const staged: StagedWrite[] = [];
    let saved: Artifact[];
    try {
      for (const { file, ...input } of copies) {
        const { name, mimeType, bytes } = file;
        staged.push({ ...input, name, mimeType, staged: await blobs.blobs.stage(bytes, signal) });
      }
      saved = await work.transact(async tx => {
        const artifacts = tx.store('artifact');
        const sources = tx.store('source');
        const saved: Artifact[] = [];
        for (const input of staged) saved.push(await publish(artifacts, sources, blobs, input));
        checkCancellation(signal, 'artifact publication');
        return saved;
      });
    } catch (error) {
      // Rollback restored the stage state. Try every discard and keep the original publication error.
      await Promise.allSettled(staged.map(input => blobs.blobs.discard(input.staged)));
      throw error;
    }
    // A provider cleanup failure leaves a durable queue entry and cannot undo a committed save.
    await blobs.flushCleanup().catch(() => undefined);
    return saved;
  }

  function updateMetadata(ref: ArtifactRef, expected: number, update: (row: ArtifactRow) => ArtifactRow) {
    return store.transact(async tx => {
      const current = requireRow(ref, await tx.read(ref));
      matchRevision(ref, expected, current.revision);
      return toArtifact(await tx.compareAndSwap(ref, expected, update(current.row)));
    });
  }

  return {
    async list(query) {
      const page = await store.list(query);
      return { ...page, items: page.items.map(toArtifact) };
    },
    async get(ref) {
      const current = await store.read(ref);
      return current && toArtifact(current);
    },
    async read(ref, signal) {
      checkCancellation(signal, 'artifact read');
      // Keep replacement cleanup from removing the old object between metadata and byte reads.
      return store.transact(async tx => {
        const current = requireRow(ref, await tx.read(ref));
        requireLive(current);
        return officeIo('artifact read', () => blobs.readPublished(current.row.blob, signal));
      });
    },
    async save(input, signal) {
      const [saved] = await saveBatch([input], signal);
      return saved!;
    },
    saveBatch,
    rename: input => updateMetadata(input.ref, input.expectedRevision, row => ({ ...row, name: input.name })),
    async setShared(input) {
      await updateMetadata(input.ref, input.expectedRevision, row => ({ ...row, shared: input.shared }));
    },
    setTrash({ ref, expectedRevision, trashed }) {
      return store.transact(async tx => toArtifact(await tx.setTrash(ref, expectedRevision, trashed)));
    },
  };
}
