import type { Artifact, ArtifactLinkRef, ArtifactRef, ArtifactWrite, OfficeArtifacts, OfficeFile } from '../export.js';
import { OfficeError } from '../core/errors.js';
import type {
  RevisionMatch, RevisionedStore, RevisionedTransaction, SourceRef, Versioned,
} from '../storage.js';
import { checkCancellation, copyFile } from './files.js';
import { matchRevision, requireRow, snapshot } from './rows.js';
import type { MemoryUnitOfWork } from './rows.js';

type ArtifactRow = {
  file: OfficeFile;
  shared: boolean;
  source?: SourceRef;
  links?: readonly ArtifactLinkRef[];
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

async function matchSource<Content>(
  sources: RevisionedTransaction<Content, SourceRef>,
  match: RevisionMatch<SourceRef> | undefined,
): Promise<SourceRef | undefined> {
  // A standalone artifact has no source revision to validate.
  if (!match) return undefined;
  const current = await sources.read(match.ref);
  matchRevision(match.ref, match.expectedRevision, current?.revision ?? null);
  requireLive(requireRow(match.ref, current));
  return match.ref;
}

async function publish<Content>(
  tx: RevisionedTransaction<ArtifactRow, ArtifactRef>,
  sources: RevisionedTransaction<Content, SourceRef>,
  { ref, file, ifMatch, links }: ArtifactWrite,
): Promise<Artifact> {
  const source = await matchSource(sources, ifMatch.source);
  const current = await tx.read(ref);
  matchRevision(ref, ifMatch.destination, current?.revision ?? null);
  // A matching tombstone must be restored explicitly before replacing its content.
  if (current) requireLive(current);
  const row: ArtifactRow = {
    file, shared: current?.row.shared ?? false,
    ...source && { source },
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

function stageWrite(input: ArtifactWrite): ArtifactWrite {
  return snapshot({ ...input, file: copyFile(input.file) });
}

export function createMemoryArtifacts<Content>(unitOfWork: MemoryUnitOfWork<OfficeFixtureRows<Content>>): OfficeArtifacts {
  const store = unitOfWork.store('artifact');

  async function saveBatch(inputs: readonly ArtifactWrite[]): Promise<Artifact[]> {
    // Own the staged bytes before waiting for the transaction. A failed batch drops these snapshots.
    const staged = inputs.map(stageWrite);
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
      const staged = stageWrite(input);
      return unitOfWork.transact(tx => publish(tx.store('artifact'), tx.store('source'), staged));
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
