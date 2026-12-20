import type { Artifact, ArtifactRef, ArtifactWrite, OfficeArtifacts, OfficeFile } from '../export.js';
import { OfficeError } from '../storage.js';
import type {
  RevisionMatch, RevisionedStore, RevisionedTransaction, SourceRef, Versioned,
} from '../storage.js';
import { checkCancellation } from './files.js';
import { matchRevision, requireRow, snapshot } from './rows.js';
import type { MemoryUnitOfWork } from './rows.js';

type ArtifactRow = {
  file: OfficeFile;
  shared: boolean;
  source?: Artifact['source'];
  links?: Artifact['links'];
};

export type OfficeFixtureRows<Content> = {
  artifact: ArtifactRow;
  source: Content;
};

type ArtifactVersion = Versioned<ArtifactRow, ArtifactRef>;

function toArtifact({ ref, row, revision, trashed }: ArtifactVersion): Artifact {
  const { file: { name, mimeType }, ...metadata } = row;
  return { ref, revision, trashed, name, mimeType, ...metadata };
}

function requireLive<Row, Ref extends string>(current: Versioned<Row, Ref>): void {
  // Trash keeps the revision for restore, but a trashed record cannot back publication or content reads.
  if (current.trashed) {
    throw new OfficeError('trashed', `Office record "${current.ref}" is in the trash.`);
  }
}

async function publish<Content>(
  tx: RevisionedTransaction<ArtifactRow, ArtifactRef>,
  sources: RevisionedTransaction<Content, SourceRef>,
  { ref, file, ifMatch, links }: ArtifactWrite,
): Promise<Artifact> {
  const source = ifMatch.source;
  // Resolve the source inside the same transaction as the destination write.
  if (source) {
    const current = await sources.read(source.ref);
    matchRevision(source.ref, source.expectedRevision, current?.revision ?? null);
    requireLive(requireRow(source.ref, current));
  }
  const current = await tx.read(ref);
  matchRevision(ref, ifMatch.destination, current?.revision ?? null);
  // A matching tombstone must be restored explicitly before replacing its content.
  if (current) requireLive(current);
  const row: ArtifactRow = {
    file, shared: current?.row.shared ?? false,
    ...source && { source: source.ref },
    ...links && { links },
  };
  const saved = current
    ? await tx.compareAndSwap(ref, current.revision, row)
    : await tx.create(ref, row);
  return toArtifact(saved);
}

async function updateMetadata(
  store: RevisionedStore<ArtifactRow, ArtifactRef>,
  { ref, expectedRevision }: RevisionMatch<ArtifactRef>,
  update: (row: ArtifactRow) => ArtifactRow,
): Promise<Artifact> {
  return store.transact(async tx => {
    const current = requireRow(ref, await tx.read(ref));
    matchRevision(ref, expectedRevision, current.revision);
    const saved = await tx.compareAndSwap(ref, expectedRevision, update(current.row));
    return toArtifact(saved);
  });
}

export function createMemoryArtifacts<Content>(unitOfWork: MemoryUnitOfWork<OfficeFixtureRows<Content>>): OfficeArtifacts {
  const store = unitOfWork.store('artifact');

  async function saveBatch(inputs: readonly ArtifactWrite[]): Promise<Artifact[]> {
    // Own the staged bytes before waiting for the transaction. A failed batch drops these snapshots.
    const staged = snapshot(inputs);
    return unitOfWork.transact(async tx => {
      const artifacts = tx.store('artifact');
      const sources = tx.store('source');
      const saved: Artifact[] = [];
      for (const input of staged) saved.push(await publish(artifacts, sources, input));
      return saved;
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
      const current = requireRow(ref, await store.read(ref));
      requireLive(current);
      checkCancellation(signal, 'artifact read');
      return current.row.file.bytes;
    },
    async save(input) {
      // A one-element batch always yields exactly one artifact on success.
      const [saved] = await saveBatch([input]) as [Artifact];
      return saved;
    },
    saveBatch,
    rename(input) {
      return updateMetadata(store, input, row => ({ ...row, file: { ...row.file, name: input.name } }));
    },
    async setShared(input) {
      await updateMetadata(store, input, row => ({ ...row, shared: input.shared }));
    },
    setTrash({ ref, expectedRevision, trashed }) {
      return store.transact(async tx => toArtifact(await tx.setTrash(ref, expectedRevision, trashed)));
    },
  };
}
