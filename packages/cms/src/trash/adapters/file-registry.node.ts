/**
 * @file `TrashRepoPort` over JSON files a host already has. Records are read where they are, in the
 * host's own format, so adopting this adapter needs no migration. Ordering, expiry and cursors come
 * from the in-memory reference adapter. Sweep leases live in this process only.
 */
import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { TRASH_KEEP_FOREVER } from "../keep-forever.js";
import { InMemoryTrashRepo } from "../repo.memory.js";
import type { TrashItem, TrashRepoPort } from "../ports.js";

type FileTrashRow = Omit<TrashItem, "purgeAfter"> & { readonly purgeAfter?: TrashItem["purgeAfter"] };

export interface TrashDocumentSource<Row extends FileTrashRow = TrashItem> {
  /** Files that may hold records. A missing file is skipped. */
  files(): Promise<readonly string[]>;
  /** The records in one parsed file, mapped from the host's format. */
  read(required: { value: unknown; filePath: string }): readonly Row[] | Promise<readonly Row[]>;
  /** The file's content without this record, or `null` to delete the file. */
  remove(required: { value: unknown; filePath: string; row: TrashItem }): unknown;
  /**
   * Writes a new record; `false` when another source owns it. Leave out when the trash adapter's
   * `hide` already writes the record. Runs under the registry lock.
   */
  insert?(required: { row: TrashItem }): Promise<boolean>;
}

/** The host's file primitives; `@jini-ai/platform/fs` exports both under these names. */
export interface FileTrashIo {
  withFileLock<T>(required: { lockPath: string; run: () => Promise<T> }, optional: { createParent: boolean }): Promise<T>;
  writeJsonFileAtomicAsync(required: { filePath: string; data: unknown }, optional: { refuseSymlink: boolean }): Promise<unknown>;
}

type FileTrashSource = TrashDocumentSource<FileTrashRow>;

export interface FileTrashRepoOptions {
  /** A file that cannot be read or decoded is left untouched and reported here. */
  onUnreadable?: (required: { filePath: string; error: unknown }) => void;
}

/** `<holdingRoot>/<entry>/<marker>` for every real entry directory; links are not followed. */
export async function listMarkerFiles({ holdingRoot, marker }: { holdingRoot: string; marker: string }): Promise<string[]> {
  const entries = await readdir(holdingRoot, { withFileTypes: true }).catch(missingAs([]));
  const files: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = join(holdingRoot, entry.name, marker);
    if ((await lstat(file).catch(missingAs(undefined)))?.isFile()) files.push(file);
  }
  return files.sort();
}

function missingAs<T>(fallback: T) {
  return (error: unknown): T => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  };
}

interface Held { row: TrashItem; source: FileTrashSource; filePath: string; value: unknown }

function hasExpiry(row: FileTrashRow): row is TrashItem {
  return row.purgeAfter !== undefined;
}

async function readHeld(source: FileTrashSource, filePath: string, options: FileTrashRepoOptions): Promise<Held[]> {
  try {
    const value: unknown = JSON.parse(await readFile(filePath, "utf8"));
    const rows = await source.read({ value, filePath });
    return rows.map((row) => ({
      row: hasExpiry(row) ? row : { ...row, purgeAfter: TRASH_KEEP_FOREVER }, source, filePath, value,
    }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") options.onUnreadable?.({ filePath, error });
    return [];
  }
}

async function loadAll(sources: readonly FileTrashSource[], options: FileTrashRepoOptions): Promise<Held[]> {
  const held: Held[] = [];
  for (const source of sources) {
    for (const filePath of await source.files()) held.push(...await readHeld(source, filePath, options));
  }
  return held;
}

async function snapshot(rows: readonly TrashItem[]): Promise<InMemoryTrashRepo> {
  const memory = new InMemoryTrashRepo({});
  for (const row of rows) await memory.insert({ row });
  return memory;
}

type Identity = Pick<TrashItem, "workspaceId" | "entityType" | "entityId">;
const sameEntity = (a: Identity, b: Identity) =>
  a.workspaceId === b.workspaceId && a.entityType === b.entityType && a.entityId === b.entityId;

async function insertNew(sources: readonly FileTrashSource[], row: TrashItem): Promise<void> {
  for (const source of sources) {
    if (await source.insert?.({ row })) return;
  }
  // Silently succeeding would leave a hidden entity with no way to restore it.
  throw new Error(`trash: no file source stored the record for ${row.entityType} '${row.entityId}'`);
}

async function removeRecord({ row, source, filePath, value }: Held, io: FileTrashIo): Promise<void> {
  const next = source.remove({ value, filePath, row });
  if (next === null) await rm(filePath, { force: true });
  else await io.writeJsonFileAtomicAsync({ filePath, data: next }, { refuseSymlink: true });
}

/**
 * @param required the record sources, the host's file primitives, and the lock file that serializes writes. The host must not
 *   already hold that lock when it calls this repository.
 * Rows without an expiry are kept until explicit removal. Supplied expiry timestamps still apply.
 * @complexity O(total bytes of every source file) per call; meant for local, human-sized trash.
 */
export function createFileTrashRepo(
  { sources, lockPath, io }: { sources: readonly FileTrashSource[]; lockPath: string; io: FileTrashIo },
  options: FileTrashRepoOptions = {},
): TrashRepoPort {
  const leases = new Map<string, string>();
  const rows = async () => (await loadAll(sources, options)).map((held) => held.row);
  const locked = <T>(run: () => Promise<T>) => io.withFileLock({ lockPath, run }, { createParent: true });

  // Each removal rereads, because the previous one may have rewritten the same file.
  const removeWhere = (matches: (row: TrashItem) => boolean) => locked(async () => {
    const found = (await loadAll(sources, options)).find((held) => matches(held.row));
    if (!found) return;
    await removeRecord(found, io);
    leases.delete(found.row.id);
  });

  return {
    insert: ({ row }) => locked(async () => {
      if ((await rows()).some((existing) => sameEntity(existing, row))) return;
      await insertNew(sources, row);
    }),
    findByEntity: async (required) => (await rows()).find((row) => sameEntity(row, required)) ?? null,
    findByIds: async (required) => (await snapshot(await rows())).findByIds(required),
    deleteById: ({ workspaceId, id }) => removeWhere((row) => row.workspaceId === workspaceId && row.id === id),
    deleteByEntity: (required) => removeWhere((row) => sameEntity(row, required)),
    list: async (required, optional) => (await snapshot(await rows())).list(required, optional),
    claimDue: (required) => locked(async () => {
      const free = (await rows()).filter((row) => (leases.get(row.id) ?? "") <= required.now);
      const claims = await (await snapshot(free)).claimDue(required);
      for (const claim of claims) leases.set(claim.id, required.leaseUntil);
      return claims;
    }),
    releaseLease: async ({ id }) => { leases.delete(id); },
  };
}
