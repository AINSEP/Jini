import type { ExecutorScope } from '../launch.js';

/**
 * A starting session adopts the run's scratch folders and deletes them when it stops. If it never
 * starts, the run's one-shot process still needs those folders, so deletions wait for the outcome.
 * They are recorded rather than awaited: a session stopping inside its own bind would deadlock.
 */
export function holdScratchCleanup(scope: ExecutorScope, runId: string) {
  const temps = scope.filesystemTemps.get(runId);
  let held: { runId: string }[] | undefined = [];
  let handedBack = false;
  const cleanup: ExecutorScope['cleanupFilesystemTemp'] = async input => {
    if (held) held.push(input);
    else if (handedBack) scope.filesystemTemps.delete(input.runId);
    else await scope.cleanupFilesystemTemp(input);
  };
  return {
    scope: { ...scope, cleanupFilesystemTemp: cleanup },
    /** The launch succeeded or the run is failing: delete what the session asked to delete. */
    async settle() {
      const pending = held ?? [];
      held = undefined;
      for (const input of pending) await scope.cleanupFilesystemTemp(input);
    },
    /** The run goes on without this session: the folders are the run's again. */
    handBack() {
      for (const input of held ?? []) scope.filesystemTemps.delete(input.runId);
      held = undefined;
      handedBack = true;
      if (temps) scope.filesystemTemps.set(runId, temps);
    },
  };
}
