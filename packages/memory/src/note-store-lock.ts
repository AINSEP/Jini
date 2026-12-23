import path from 'node:path';
import type { FileLockPort } from '@jini-ai/core/contracts/runtime';

/** The repo's file-lock contract, injected by a host whose processes share a notes folder. */
export type NoteStoreLockPort = FileLockPort;

/** Does not end in `.md`, so no listing can read it as a note. */
const NOTE_LOCK_FILE = '.notes.lock';
/** Only an owner whose liveness is unknown ages out; a note write takes milliseconds. */
const STALE_AFTER_MS = 30_000;

/** The last change per folder in this process, shared by every store so that they take turns. */
const folderTails = new Map<string, Promise<void>>();

function runInTurn<T>({ folder, run }: { folder: string; run: () => Promise<T> }): Promise<T> {
  const result = (folderTails.get(folder) ?? Promise.resolve()).then(run);
  const tail = result.then(() => undefined, () => undefined);
  folderTails.set(folder, tail);
  void tail.then(() => {
    if (folderTails.get(folder) === tail) folderTails.delete(folder);
  });
  return result;
}

/**
 * Run one read-check-write while no other store changes the folder. Without a `fileLock` that covers
 * this process only. With one, `run` receives `assertHeld` so the write can be refused if the lock was
 * taken over, and a wait past the deadline throws without running it.
 */
export async function withNoteFolderLock<T>(
  { folder, run }: { folder: string; run: (assertHeld?: () => Promise<void>) => Promise<T> },
  { fileLock }: { fileLock?: NoteStoreLockPort | undefined } = {},
): Promise<T> {
  if (!fileLock) return runInTurn({ folder, run: () => run() });
  const lockPath = path.join(folder, NOTE_LOCK_FILE);
  return fileLock.withFileLock(
    { lockPath, run: lock => run(() => lock.assertHeld({})) },
    {
      staleMs: STALE_AFTER_MS,
      timeoutMessage: ({ waitMs }) => `note store: another writer still holds the folder lock "${lockPath}" after ${waitMs}ms; nothing was written`,
    },
  );
}
