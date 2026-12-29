/**
 * @file Whole-file writes for the local blob tree. The bytes are complete and flushed in a temporary
 * file beside the target before the target's name changes hands, so a failed write (disk full) leaves
 * neither a partial blob nor a damaged old one. `blob-temporaries.ts` sweeps what a killed process leaves.
 */
import { randomUUID } from "node:crypto";
import { link, lstat, open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { bestEffort } from "@jini-ai/core/errors/idioms";
import { errorCodeOf } from "@jini-ai/core/primitives/errors";
import { exponentialBackoffMs, createConsoleLogger } from "@jini-ai/core/primitives";

const logger = createConsoleLogger({ prefix: "media" });

interface BlobFileWrite { filePath: string; content: Uint8Array }

const NO_HARD_LINKS: ReadonlySet<unknown> = new Set<unknown>(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
const NO_DIRECTORY_SYNC: ReadonlySet<unknown> = new Set<unknown>(["EPERM", "EISDIR", "EINVAL", "EACCES", "ENOTSUP"]);

const RENAME_BUSY: ReadonlySet<unknown> = new Set<unknown>(["EPERM", "EBUSY"]);

const hasCode = (error: unknown, codes: ReadonlySet<unknown>) => codes.has(errorCodeOf({ error }));

/** "wx" write that removes its own partial file on failure, and only its own: another writer may
 * have replaced the name in the meantime, so the inode is checked. */
async function writeNewFile({ filePath, content }: BlobFileWrite, { mode }: { mode?: number } = {}): Promise<void> {
  const handle = await open(filePath, "wx", mode);
  let inode: number | undefined;
  try {
    inode = (await handle.stat()).ino;
    await handle.writeFile(content);
    // The mode given to `open` is reduced by the umask.
    if (mode !== undefined) await handle.chmod(mode);
    await handle.sync();
  } catch (error) {
    await bestEffort({ step: "Remove a partial media file", logger, work: async () => {
      if ((await lstat(filePath)).ino === inode) await rm(filePath, { force: true });
    } });
    throw error;
  } finally {
    await handle.close();
  }
}

/** Makes the new name survive a power cut. Windows cannot flush a directory handle. */
async function syncDirectory({ directory }: { directory: string }): Promise<void> {
  if (process.platform === "win32") return;
  try {
    const handle = await open(directory, "r");
    try { await handle.sync(); } finally { await handle.close(); }
  } catch (error) {
    if (!hasCode(error, NO_DIRECTORY_SYNC)) throw error;
  }
}

async function modeOf({ filePath }: { filePath: string }): Promise<number> {
  try {
    return (await stat(filePath)).mode & 0o777;
  } catch (error) {
    if (errorCodeOf({ error }) !== "ENOENT") throw error;
    return 0o644;
  }
}

/** Editors and antivirus can hold a Windows file for a moment, so a refused rename is tried 5 times. */
async function renameWithRetry({ from, to }: { from: string; to: string }): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try { await rename(from, to); return; }
    catch (error) {
      if (attempt >= 4 || !hasCode(error, RENAME_BUSY)) throw error;
      await new Promise<void>((resolve) => { setTimeout(resolve, exponentialBackoffMs({ baseMs: 10, step: attempt })); });
    }
  }
}

/** Cleanup never hides the failure that led to it. */
const removeTemporary = ({ temporary }: { temporary: string }) =>
  bestEffort({ step: "Remove a media temporary", logger, work: () => rm(temporary, { force: true }) });

/** Replaces by rename and keeps the old file's mode.
 * @complexity O(n) in the content. */
export async function replaceBlobFile({ filePath, content }: BlobFileWrite, _optional: Record<string, never> = {}): Promise<void> {
  const directory = dirname(filePath);
  const temporary = join(directory, `.${basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  const mode = await modeOf({ filePath });
  try {
    await writeNewFile({ filePath: temporary, content }, { mode });
    await renameWithRetry({ from: temporary, to: filePath });
  } finally {
    await removeTemporary({ temporary });
  }
  await syncDirectory({ directory });
}

async function createUnlessTaken({ create }: { create: () => Promise<void> }): Promise<boolean> {
  try {
    await create();
    return true;
  } catch (error) {
    if (errorCodeOf({ error }) === "EEXIST") return false;
    throw error;
  }
}

async function linkIntoPlace({ filePath, content }: BlobFileWrite): Promise<void> {
  const temporary = join(dirname(filePath), `.${randomUUID()}.tmp`);
  try {
    await writeNewFile({ filePath: temporary, content });
    await link(temporary, filePath);
  } catch (error) {
    if (!hasCode(error, NO_HARD_LINKS)) throw error;
    await writeNewFile({ filePath, content });
  } finally {
    await removeTemporary({ temporary });
  }
}

async function isTaken({ filePath }: { filePath: string }): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (errorCodeOf({ error }) !== "ENOENT") throw error;
    return false;
  }
}

/** Creates the file only when the name is free; of two racing writers exactly one creates it.
 * @complexity O(n) in the content. */
export async function createBlobFile(required: BlobFileWrite, _optional: Record<string, never> = {}): Promise<{ created: boolean }> {
  // Only saves a write (and a disk-full failure) for a taken name; `link` still decides.
  if (await isTaken(required)) return { created: false };
  const created = await createUnlessTaken({ create: () => linkIntoPlace(required) });
  if (created) await syncDirectory({ directory: dirname(required.filePath) });
  return { created };
}
