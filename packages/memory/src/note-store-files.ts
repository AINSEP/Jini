import type { promises as nodeFilesystem } from 'node:fs';
import path from 'node:path';

/** Native filesystem adapter contract; its methods retain the Node protocol. */
export type NoteStoreFilesystemPort = Pick<typeof nodeFilesystem,
  'mkdir' | 'realpath' | 'lstat' | 'readFile' | 'readdir' | 'open' | 'rename' | 'unlink'>
  & Partial<Pick<typeof nodeFilesystem, 'link'>>;

type ReadState = { readonly fsp: NoteStoreFilesystemPort };
type WriteState = ReadState & { readonly ids: () => string; readonly assertHeld?: () => Promise<void> };

/** Reads a file only if it is a regular file (not a symlink/directory/device), rejecting via `lstat` rather than following. */
export async function readRegularFileStrict(s: ReadState, { filePath }: { filePath: string }): Promise<{ raw: string; mtimeMs: number }> {
  const { fsp } = s;
  const st = await fsp.lstat(filePath);
  if (!st.isFile()) {
    const err = new Error(`refusing to read non-regular-file path: ${filePath}`) as NodeJS.ErrnoException;
    err.code = 'ENOTREG';
    throw err;
  }
  const raw = await fsp.readFile(filePath, 'utf8');
  return { raw, mtimeMs: st.mtimeMs };
}

export function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/** Same regular-file guard as `readRegularFileStrict`, but reports "not found/unreadable" as `null` instead of throwing — for best-effort read paths.
 * Best-effort reads can skip inaccessible entries. A create must distinguish missing files from read failures. */
export async function readRegularFileOrNull(s: ReadState, { filePath }: { filePath: string }, { strict = false } = {}): Promise<{ raw: string; mtimeMs: number } | null> {
  try {
    return await readRegularFileStrict(s, { filePath });
  } catch (error) {
    if (strict && !isMissingFile(error)) throw error;
    return null;
  }
}

async function syncNoteFile(handle: Awaited<ReturnType<NoteStoreFilesystemPort['open']>>, data: string): Promise<void> {
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function alreadyExists(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'EEXIST';
}

/** Older adapters can still reserve the destination with open('wx'). */
async function writeExclusiveFile({ fsp, filePath, data }: { fsp: NoteStoreFilesystemPort; filePath: string; data: string }): Promise<boolean> {
  const handle = await fsp.open(filePath, 'wx').catch(error => {
    if (alreadyExists(error)) return null;
    throw error;
  });
  if (!handle) return false;
  try {
    await syncNoteFile(handle, data);
    return true;
  } catch (error) {
    await fsp.unlink(filePath).catch(() => {});
    throw error;
  }
}

/**
 * Write `data` to `filePath` via a same-directory temp file plus atomic
 * rename, so a concurrent reader or a crash mid-write never observes a
 * torn/partial file. Because `rename` replaces the destination *name*
 * rather than following it, this is also symlink-safe: if `filePath`
 * happened to be a pre-existing symlink, the rename atomically replaces
 * the symlink itself with the new regular file instead of writing through
 * it to whatever it pointed at.
 */
export async function atomicWriteFile(s: WriteState, { filePath, data }: { filePath: string; data: string }, { exclusive = false } = {}): Promise<boolean> {
  const { fsp, ids } = s;
  if (exclusive && !fsp.link) {
    await s.assertHeld?.();
    return writeExclusiveFile({ fsp, filePath, data });
  }
  const tempId = ids();
  if (!/^[a-zA-Z0-9_.-]+$/.test(tempId)) throw new Error('invalid temporary note file id');
  const dirName = path.dirname(filePath);
  const tmpPath = path.join(
    dirName,
    `.${path.basename(filePath)}.${tempId}.tmp`,
  );
  const handle = await fsp.open(tmpPath, 'wx');
  try {
    await syncNoteFile(handle, data);
    // Publishing is the step that must never happen after the folder lock was taken over.
    await s.assertHeld?.();
    if (!exclusive) {
      await fsp.rename(tmpPath, filePath);
      return true;
    }
    // Link the complete file without replacing a name another store has already claimed.
    return await fsp.link!(tmpPath, filePath).then(() => true, error => {
      if (alreadyExists(error)) return false;
      throw error;
    });
  } finally {
    await fsp.unlink(tmpPath).catch(() => {});
  }
}
