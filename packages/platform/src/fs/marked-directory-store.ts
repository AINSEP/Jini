import { constants, renameSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { writeJsonFileAtomicAsync } from './atomic-write.js';
import { withFileLock } from './file-lock.js';
import { fallbackIfMissing } from './errno.js';

export type AppTrashMarker = {
  row: { id: string; entityId: string; entityType: 'App'; title: string; by: 'owner' | 'agent'; trashedAt: string };
  platform: string;
};

type Input<T> = {
  liveRoot: string;
  holdingRoot: string;
  marker: string;
  decode(value: unknown, directoryId: string): T | undefined;
  /** Generic schemas can supply an identity accessor; the default uses the app marker format. */
  entityIdOf?(metadata: T): string | undefined;
};
type Move<T> = {
  entityId: string; id: string; metadata: T; signal: AbortSignal;
  withCommit(commit: () => Promise<void>): Promise<void>;
};

function isComponent(id: string): boolean {
  return id.length > 0 && id !== '.' && id !== '..' && !/[\\/:\x00-\x1f\x7f]/.test(id) &&
    !/[. ]$/.test(id);
}

function component(id: string): string {
  if (!isComponent(id)) throw new Error('Invalid directory store identity');
  return id;
}

function defaultEntityId(metadata: unknown): string | undefined {
  const value = (metadata as Partial<AppTrashMarker> | null)?.row?.entityId;
  return typeof value === 'string' ? value : undefined;
}

async function pathStat(target: string) {
  try { return await lstat(target); }
  catch (error) { return fallbackIfMissing({ error, fallback: undefined }); }
}

async function realDirectory(target: string): Promise<string | undefined> {
  const stat = await pathStat(target);
  // A link or non-directory occupying a reserved name is not a usable directory.
  return stat?.isDirectory() ? realpath(target) : undefined;
}

async function readMarker<T>(directory: string, id: string, input: Input<T>): Promise<T | undefined> {
  const file = path.join(directory, input.marker);
  if (!(await pathStat(file))?.isFile()) return undefined;
  // A swapped link or FIFO must not redirect or block a marker read.
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) throw new Error('No safe marker open flags');
  const descriptor = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await descriptor.stat()).isFile()) return undefined;
    const data: unknown = JSON.parse(await descriptor.readFile('utf8'));
    return input.decode(data, id);
  } finally {
    await descriptor.close();
  }
}

async function parked<T>(directory: string, id: string, input: Input<T>) {
  const real = await realDirectory(directory);
  if (!real || real !== directory) return undefined;
  return readMarker(real, id, input);
}

async function roots(input: Pick<Input<unknown>, 'liveRoot' | 'holdingRoot'>) {
  const live = await realDirectory(path.resolve(input.liveRoot));
  const holding = await realDirectory(path.resolve(input.holdingRoot));
  if (!live || !holding || live === holding) throw new Error('Invalid directory store roots');
  return { live, holding };
}

export function createMarkedDirectoryStore<T>({ entityIdOf = defaultEntityId, ...input }: Input<T>) {
  component(input.marker);
  const holdingPath = path.resolve(input.holdingRoot);

  async function list(): Promise<readonly { id: string; metadata: T }[]> {
    const holding = await realDirectory(holdingPath);
    if (!holding) return [];
    const records: { id: string; metadata: T }[] = [];
    for (const id of (await readdir(holding)).sort()) {
      if (!isComponent(id)) continue;
      const metadata = await parked(path.join(holding, id), id, input);
      const entityId = metadata === undefined ? undefined : entityIdOf(metadata);
      if (metadata !== undefined && entityId && isComponent(entityId)) records.push({ id, metadata });
    }
    return records;
  }

  async function moveIn(move: Move<T>): Promise<'moved' | 'already-moved'> {
    const id = component(move.id);
    const entityId = component(move.entityId);
    const metadata = input.decode(structuredClone(move.metadata), id);
    if (metadata === undefined || entityIdOf(metadata) !== entityId) throw new Error('Invalid directory marker identity');
    move.signal.throwIfAborted();
    await mkdir(holdingPath, { recursive: true, mode: 0o700 });
    const locations = await roots(input);
    return withFileLock({ lockPath: path.join(locations.holding, '.directory-store.lock'), run: lock =>
      moveMarked({ move, metadata, locations, input, assertHeld: () => lock.assertHeld({}) }) });
  }

  async function restore({ id, entityId, signal }: { id: string; entityId: string; signal: AbortSignal }): Promise<'restored' | 'occupied' | 'missing'> {
    component(id);
    component(entityId);
    signal.throwIfAborted();
    if (!await pathStat(holdingPath)) return 'missing';
    const { live, holding } = await roots(input);
    return withFileLock({ lockPath: path.join(holding, '.directory-store.lock'), run: async lock => {
      const source = path.join(holding, id);
      const target = path.join(live, entityId);
      const metadata = await parked(source, id, input);
      if (metadata === undefined || entityIdOf(metadata) !== entityId) return 'missing';
      await lock.assertHeld({});
      if (await pathStat(target)) return 'occupied';
      signal.throwIfAborted();
      renameSync(source, target);
      return 'restored';
    } });
  }

  return { list, moveIn, restore };
}

async function moveMarked<T>({ move, metadata, locations, input, assertHeld }: {
  move: Move<T>; metadata: T; locations: { live: string; holding: string };
  input: Input<T>; assertHeld(): Promise<void>;
}): Promise<'moved' | 'already-moved'> {
  const source = path.join(locations.live, move.entityId);
  const target = path.join(locations.holding, move.id);
  if (await pathStat(target)) {
    // A parked record is proof of a completed retry only when both identity and metadata agree.
    if (!await pathStat(source) && isDeepStrictEqual(await parked(target, move.id, input), metadata)) return 'already-moved';
    throw new Error('Directory store target is occupied');
  }
  if (await realDirectory(source) !== source) throw new Error('Invalid live directory');
  const prepare = async () => {
    await assertHeld();
    move.signal.throwIfAborted();
    if (await realDirectory(source) !== source) throw new Error('Invalid live directory');
    await writeJsonFileAtomicAsync({ filePath: path.join(source, input.marker), data: metadata }, { refuseSymlink: true });
  };
  await commitMove({ move, source, target, assertHeld, prepare });
  return 'moved';
}

async function commitMove({ move, source, target, assertHeld, prepare }: {
  move: Move<unknown>; source: string; target: string; assertHeld(): Promise<void>; prepare(): Promise<void>;
}): Promise<void> {
  let pending: Promise<void> | undefined;
  let open = true;
  let committed = false;
  const commit = () => {
    if (!open) return Promise.reject(new Error('Directory move gate already closed'));
    if (pending) return pending;
    pending = (async () => {
      // Source draining belongs to the host gate and must happen before marker preparation.
      await prepare();
      await assertHeld();
      if (await realDirectory(source) !== source || await pathStat(target)) throw new Error('Directory move changed');
      // A fire-and-forget callback cannot commit after the enclosing host gate exits.
      if (!open) throw new Error('Directory move gate already closed');
      move.signal.throwIfAborted();
      // Rename is the only commit point. EXDEV preserves the live app and its ignored marker.
      renameSync(source, target);
      committed = true;
    })();
    return pending;
  };
  try {
    try { await move.withCommit(commit); }
    finally { open = false; await pending; }
    if (!committed) throw new Error('Directory move gate did not commit');
  } catch (error) {
    // Preview cleanup can fail after rename; the move has already committed in that case.
    if (!committed) throw error;
  }
}
