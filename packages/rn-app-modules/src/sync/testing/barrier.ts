/**
 * @file A deterministic suspension barrier for the Sync fixture.
 *
 * A host commit is asynchronous in production, so a result can be captured under one grant and
 * only applied after the user signed out and back in. The in-memory fixture commits synchronously,
 * which would make such a "delayed" result already resolved and prove nothing. Arming a barrier
 * for one host operation holds that commit at a real `await` until the test releases it, so the
 * grant check inside the commit runs after the re-login, exactly as it would in production.
 */

/** Which host operation to hold. Matches the operation labels the fixture hosts pass. */
export type BarrierOperation =
  | 'local.commitWrite'
  | 'local.markDispatched'
  | 'local.applyPush'
  | 'local.applyChanges'
  | 'local.saveSnapshot';

/** What a test drives. */
export interface SyncBarrier {
  /** Holds the next matching operation until `release`. */
  arm(operation: BarrierOperation): void;
  /** Called by a host at the start of an operation; resolves immediately unless armed. */
  pass(operation: BarrierOperation): Promise<void>;
  /** Lets a held operation continue. No-op when nothing is held. */
  release(): void;
  /** Resolves once an armed operation is actually suspended (or at once if it already is). */
  whenSuspended(): Promise<void>;
  /** True while an operation is held. */
  isSuspended(): boolean;
}

/**
 * Creates a barrier that holds at most one operation at a time.
 *
 * @complexity O(1) per operation.
 */
export function createSyncBarrier(): SyncBarrier {
  const armed = new Set<BarrierOperation>();
  let releaseHeld: (() => void) | null = null;
  let notifySuspended: (() => void) | null = null;
  let suspended = false;
  return {
    arm(operation): void { armed.add(operation); },
    async pass(operation): Promise<void> {
      if (!armed.delete(operation)) return;
      suspended = true;
      notifySuspended?.();
      notifySuspended = null;
      await new Promise<void>(resolve => { releaseHeld = resolve; });
      releaseHeld = null;
      suspended = false;
    },
    release(): void {
      releaseHeld?.();
    },
    whenSuspended(): Promise<void> {
      if (suspended) return Promise.resolve();
      return new Promise<void>(resolve => { notifySuspended = resolve; });
    },
    isSuspended(): boolean { return suspended; },
  };
}
