import path from 'node:path';
import type { FileLockPort } from '@jini-ai/core/contracts/runtime';

/** The repo's file-lock contract, injected by a host with several stores or processes on one notes folder. */
export type NoteStoreLockPort = FileLockPort;

/** Does not end in `.md`, so no listing can read it as a note. */
const NOTE_LOCK_FILE = '.notes.lock';
/** Only an owner whose liveness is unknown ages out; a note write takes milliseconds. */
const STALE_AFTER_MS = 30_000;

/**
 * Run one read-check-write while holding the host's lock for the folder, if it injected one. `run`
 * receives `assertHeld` so the write can be refused if the lock was taken over; a wait past the
 * deadline throws without running it.
 */
export async function withNoteFolderLock<T>(
  { folder, run }: { folder: string; run: (assertHeld?: () => Promise<void>) => Promise<T> },
  { fileLock }: { fileLock?: NoteStoreLockPort | undefined } = {},
): Promise<T> {
  if (!fileLock) return run();
  const lockPath = path.join(folder, NOTE_LOCK_FILE);
  return fileLock.withFileLock(
    { lockPath, run: lock => run(() => lock.assertHeld({})) },
    {
      staleMs: STALE_AFTER_MS,
      timeoutMessage: ({ waitMs }) => `note store: another writer still holds the folder lock "${lockPath}" after ${waitMs}ms; nothing was written`,
    },
  );
}
