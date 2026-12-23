import path from 'node:path';
import { stat } from 'node:fs/promises';
import type { FileLockPort } from '@jini-ai/core/contracts/runtime';
import { withFileLock } from '@jini-ai/platform/fs/file-lock';
import { isMissingFile } from './note-store-files.js';

/** The repo's file-lock contract; the default is platform's exclusively-created lock file. */
export type NoteStoreLockPort = FileLockPort;

/** Does not end in `.md`, so no listing can read it as a note. */
const NOTE_LOCK_FILE = '.notes.lock';
/** Only an owner whose liveness is unknown ages out; a note write takes milliseconds. */
const STALE_AFTER_MS = 30_000;

const LOCAL_DISK_LOCK: NoteStoreLockPort = { withFileLock };

/** A host filesystem that is not the local disk has no folder here to put a lock file in. */
async function isOnLocalDisk(folder: string): Promise<boolean> {
  try {
    await stat(folder);
    return true;
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

/**
 * Run one read-check-write while holding the folder's lock. `run` receives `assertHeld` so the write
 * can be refused if the lock was taken over; a wait past the deadline throws without running it.
 */
export async function withNoteFolderLock<T>(
  { folder, run }: { folder: string; run: (assertHeld?: () => Promise<void>) => Promise<T> },
  { fileLock }: { fileLock?: NoteStoreLockPort | undefined } = {},
): Promise<T> {
  if (!fileLock && !await isOnLocalDisk(folder)) return run();
  const lockPath = path.join(folder, NOTE_LOCK_FILE);
  return (fileLock ?? LOCAL_DISK_LOCK).withFileLock(
    { lockPath, run: lock => run(() => lock.assertHeld({})) },
    {
      staleMs: STALE_AFTER_MS,
      timeoutMessage: ({ waitMs }) => `note store: another writer still holds the folder lock "${lockPath}" after ${waitMs}ms; nothing was written`,
    },
  );
}
