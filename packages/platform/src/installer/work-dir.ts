import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { FileLockTimeoutError } from '@jini-ai/core/contracts/runtime';
import { errorCodeOf, fallbackIfMissing } from '../fs/errno.js';
import { withFileLock } from '../fs/file-lock.js';

/** The ownership marker inside a work folder: a file lock held for as long as its install or download runs. */
const marker = '.owner';
const prefixes = ['.release-', '.download-'] as const;
const day = 24 * 60 * 60 * 1000;

const isMissing = (error: unknown) => errorCodeOf({ error }) === 'ENOENT';
const lstatIfPresent = (path: string) => lstat(path).catch((error: unknown) => fallbackIfMissing({ error, fallback: undefined }));

/** Run `run` in a new private folder under `parent`, owned until it has been removed. */
export async function withWorkDir<T>(parent: string, prefix: (typeof prefixes)[number], run: (work: string) => Promise<T>): Promise<T> {
  const work = await mkdtemp(join(parent, prefix));
  const remove = () => rm(work, { recursive: true, force: true });
  try {
    return await withFileLock({ lockPath: join(work, marker), run: async () => {
      // Removed while still owned, so a cleanup never sees a finished folder without its marker.
      try { return await run(work); } finally { await remove(); }
    } }, { staleMs: Infinity, suppressReleaseErrors: true });
  } finally {
    await remove();
  }
}

/** A folder without a marker was left by an older installer, or was created a moment ago; only age tells them apart. */
async function mayBeAbandoned(path: string, unmarkedMinAgeMs: number): Promise<boolean> {
  const folder = await lstatIfPresent(path);
  if (!folder?.isDirectory()) return false;
  const owner = await lstatIfPresent(join(path, marker));
  return owner ? owner.isFile() : Date.now() - folder.mtimeMs >= unmarkedMinAgeMs;
}

/** Remove one folder if its owner is gone. A live owner keeps the lock, and the folder stays. */
async function removeIfUnowned(path: string): Promise<boolean> {
  try {
    await withFileLock({ lockPath: join(path, marker), run: () => rm(path, { recursive: true, force: true }) },
      // The wait only has to outlast breaking a dead owner's lock.
      { staleMs: Infinity, timeoutMs: 100, suppressReleaseErrors: true });
    return true;
  } catch (error) {
    if (error instanceof FileLockTimeoutError || isMissing(error)) return false;
    throw error;
  }
}

export interface RemoveInstallLeftoversOptions {
  /** The youngest age at which a folder with no ownership marker is removed. Defaults to 24 hours. */
  unmarkedMinAgeMs?: number;
  signal?: AbortSignal;
}

/**
 * Remove the `.release-*` and `.download-*` folders that interrupted installs and downloads left directly under
 * `parent`, and return their paths. Folders owned by a running process are kept. Links, files and every other name
 * are left alone.
 * @example await removeInstallLeftovers(dirname(target))
 */
export async function removeInstallLeftovers(parent: string, options: RemoveInstallLeftoversOptions = {}): Promise<string[]> {
  const { unmarkedMinAgeMs = day, signal } = options;
  const names = await readdir(parent).catch((error: unknown) => fallbackIfMissing({ error, fallback: [] as string[] }));
  const removed: string[] = [];
  for (const name of names) {
    signal?.throwIfAborted();
    if (!prefixes.some(prefix => name.startsWith(prefix))) continue;
    const path = join(resolve(parent), name);
    if (await mayBeAbandoned(path, unmarkedMinAgeMs) && await removeIfUnowned(path)) removed.push(path);
  }
  return removed;
}
