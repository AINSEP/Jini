import path from "node:path";
import { DATABASE_COPY_RETENTION, selectDatabaseCopiesToPrune, type DatabaseCopy } from "./backup-policy.js";

type NoOptions = Record<string, never>;
type Work<T> = () => Promise<T>;

export interface CopyCoordinator {
  holdCopy<T>(required: { path: string; work: Work<T> }, optional?: NoOptions): Promise<T>;
  runExclusive<T>(required: { opsDir: string; work: Work<T> }, optional?: NoOptions): Promise<T>;
  held(): ReadonlySet<string>;
}

/**
 * Queue publication and pruning by resolved directory and track overlapping readers by resolved
 * file path. Use the same coordinator for all operations that touch those copies in this process.
 * @complexity O(1) per queue/hold operation, O(active copies) per snapshot.
 * @example const copies = createCopyCoordinator({});
 */
export function createCopyCoordinator(_required: NoOptions, _optional: NoOptions = {}): CopyCoordinator {
  const queues = new Map<string, Promise<unknown>>();
  const readers = new Map<string, number>();

  function runExclusive<T>({ opsDir, work }: { opsDir: string; work: Work<T> }): Promise<T> {
    const directory = path.resolve(opsDir);
    const result = (queues.get(directory) ?? Promise.resolve()).then(work);
    // Report failure to this caller but let subsequent work enter the lane.
    const tail = result.catch(() => undefined);
    queues.set(directory, tail);
    void tail.then(() => {
      // A newer operation may already have replaced this tail.
      if (queues.get(directory) === tail) queues.delete(directory);
    });
    return result;
  }

  return {
    runExclusive,
    async holdCopy({ path: file, work }) {
      const key = path.resolve(file);
      await runExclusive({
        opsDir: path.dirname(key),
        work: async () => {
          readers.set(key, (readers.get(key) ?? 0) + 1);
        },
      });
      // The registration waits for any current pruner. Reading outside the lane lets
      // other readers overlap and lets publishers progress with this file protected.
      try {
        return await work();
      } finally {
        const remaining = readers.get(key)! - 1;
        // Keep the protection until all concurrent readers finish.
        if (remaining > 0) readers.set(key, remaining);
        else readers.delete(key);
      }
    },
    held: () => new Set(readers.keys()),
  };
}

export interface DatabaseCopyFs {
  readdir(dir: string): Promise<string[]>;
  lstat(file: string): Promise<{ size: number; isFile(): boolean }>;
  unlink(file: string): Promise<void>;
}

export interface ListedDatabaseCopy extends DatabaseCopy {
  readonly bytes: number;
}

export interface ListMigrationCopiesRequired {
  readonly opsDir: string;
  readonly fs: Pick<DatabaseCopyFs, "readdir" | "lstat">;
  /** Return the creation time in epoch milliseconds for an owned filename. */
  readonly recognizeTimestamp: (name: string) => number | null | undefined;
}

const SIDECARS = ["-wal", "-shm"] as const;

function ignoreMissing(error: NodeJS.ErrnoException): void {
  // Directory and unlink races are benign only when the target is already absent.
  if (error.code !== "ENOENT") throw error;
}

async function readCopySize(file: string, fs: Pick<DatabaseCopyFs, "lstat">): Promise<number | undefined> {
  const stats = await fs.lstat(file).catch(() => undefined);
  // Do not count symlinks, directories, or entries that disappeared during discovery.
  return stats?.isFile() ? stats.size : undefined;
}

async function measureCopy(
  filePath: string,
  createdAt: number,
  fs: Pick<DatabaseCopyFs, "lstat">,
): Promise<ListedDatabaseCopy | undefined> {
  const mainBytes = await readCopySize(filePath, fs);
  // A sidecar alone cannot qualify as a copy.
  if (mainBytes === undefined) return undefined;
  let bytes = mainBytes;
  for (const suffix of SIDECARS) bytes += (await readCopySize(filePath + suffix, fs)) ?? 0;
  return { filePath, createdAt, bytes };
}

/**
 * List owned regular copies newest first and account for regular SQLite sidecars.
 * @complexity O(n log n) across directory entries.
 * @example await listMigrationCopies({ opsDir, fs, recognizeTimestamp });
 */
export async function listMigrationCopies(
  { opsDir, fs, recognizeTimestamp }: ListMigrationCopiesRequired,
  _optional: NoOptions = {},
): Promise<ListedDatabaseCopy[]> {
  const entries = await fs.readdir(opsDir).catch((error: NodeJS.ErrnoException) => {
    ignoreMissing(error);
    return [];
  });
  const directory = path.resolve(opsDir);
  const copies: ListedDatabaseCopy[] = [];
  for (const name of entries) {
    const createdAt = recognizeTimestamp(name);
    // Only timestamps from the host's filename grammar can enter retention.
    if (createdAt == null || Number.isNaN(createdAt)) continue;
    const copy = await measureCopy(path.join(directory, name), createdAt, fs);
    if (copy) copies.push(copy);
  }
  return copies.sort((a, b) => b.createdAt - a.createdAt || b.filePath.localeCompare(a.filePath));
}

export interface PruneMigrationCopiesRequired extends ListMigrationCopiesRequired {
  readonly fs: DatabaseCopyFs;
  readonly justWritten?: string;
  readonly verify: (required: { path: string }, optional?: NoOptions) => Promise<boolean>;
  readonly held: CopyCoordinator["held"];
  readonly listProtected: () => Promise<readonly string[]>;
  readonly selectCopies?: typeof selectDatabaseCopiesToPrune;
}

async function verifyAnchor(path: string, verify: PruneMigrationCopiesRequired["verify"]): Promise<boolean> {
  try {
    return await verify({ path });
  } catch {
    // A torn or inaccessible copy cannot anchor a recoverable retention window.
    return false;
  }
}

/**
 * Prune under the caller's existing directory lane, after verifying the newest copy.
 * @complexity O(n log n) for discovery and selection, followed by sequential unlinks.
 * @example await coordinator.runExclusive({ opsDir, work: () => pruneMigrationCopies(ports) });
 */
export async function pruneMigrationCopies(
  required: PruneMigrationCopiesRequired,
  { keep = DATABASE_COPY_RETENTION, limit = 20, signal }: { keep?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<{ removed: number; freedBytes: number }> {
  const { fs, held, justWritten, listProtected, verify, selectCopies = selectDatabaseCopiesToPrune } = required;
  const copies = await listMigrationCopies(required);
  const newest = copies[0];
  const empty = { removed: 0, freedBytes: 0 };
  // A publication can only anchor pruning if it is still the newest discovered copy.
  if (!newest || (justWritten !== undefined && path.resolve(justWritten) !== newest.filePath)) return empty;
  // A recent timestamp cannot guarantee that SQLite can read the copy.
  if (!(await verifyAnchor(newest.filePath, verify))) return empty;
  const protectedPaths = new Set([...(await listProtected()).map(file => path.resolve(file)), ...held()]);
  const victims = selectCopies({ copies, verifiedNewest: newest.filePath }, { keep, protectedPaths });
  return removeCopies({ victims: victims.slice(0, limit), fs, held }, { signal });
}

async function removeCopies(
  { victims, fs, held }: { victims: readonly (DatabaseCopy & { bytes?: number })[]; fs: DatabaseCopyFs; held: CopyCoordinator["held"] },
  { signal }: { signal: AbortSignal | undefined },
): Promise<{ removed: number; freedBytes: number }> {
  const result = { removed: 0, freedBytes: 0 };
  for (const { filePath, bytes } of victims) {
    // Recheck just before deletion. Finish the sidecars of a victim once deletion starts.
    if (signal?.aborted || held().has(filePath)) continue;
    await fs.unlink(filePath).catch(ignoreMissing);
    for (const suffix of SIDECARS) await fs.unlink(filePath + suffix).catch(ignoreMissing);
    result.removed += 1;
    result.freedBytes += bytes ?? 0;
  }
  return result;
}

export type ReadonlySqliteCopyOpener = (
  file: string,
  options: { readonly: true; fileMustExist: true },
) => {
  pragma(source: string, options: { simple: true }): unknown;
  close(): void;
};

/**
 * Check a copy without creating or changing it. SQLite must return the exact value "ok".
 * @complexity O(copy size).
 * @example await quickCheckSqliteCopy({ path: file, open });
 */
export async function quickCheckSqliteCopy(
  { path: file, open }: { path: string; open: ReadonlySqliteCopyOpener },
  _optional: NoOptions = {},
): Promise<boolean> {
  try {
    const connection = open(file, { readonly: true, fileMustExist: true });
    try {
      return connection.pragma("quick_check", { simple: true }) === "ok";
    } finally {
      connection.close();
    }
  } catch {
    // Any open, read, or close failure leaves the copy unverified.
    return false;
  }
}
