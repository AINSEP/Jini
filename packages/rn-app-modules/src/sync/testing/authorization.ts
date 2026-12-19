/**
 * @file A mutable grant authority for the fixture.
 *
 * It hands out a fresh, strictly higher epoch on every sign-in or re-grant, even for the same
 * account, and reports `null` once access ends. The core re-checks it inside every commit, so a
 * test can end access between dispatch and commit and observe that nothing is written.
 */
import type { SyncScope } from '../core/contracts.js';
import { normalizeSyncScope, syncScopeKey } from '../core/scope.js';
import type { SyncGrantAuthorization } from '../core/ports.js';

/** What the fixture exposes to drive authorization changes. */
export interface MutableGrantAuthorization extends SyncGrantAuthorization {
  /** Issues a fresh epoch for a scope and makes it current. Returns the new epoch. */
  grant(required: { scope: SyncScope }): number;
  /** Ends access for a scope: `currentEpoch` returns `null` until the next grant. */
  revoke(required: { scope: SyncScope }): void;
  /** The current epoch or `null`, without creating state. */
  currentEpoch(required: { scope: SyncScope }): number | null;
}

/**
 * Creates a grant registry. Epochs increase per scope and are never reused, so a same-account
 * re-login is a distinct epoch.
 *
 * @complexity O(1) per operation.
 */
export function createMutableGrantAuthorization(): MutableGrantAuthorization {
  const epochs = new Map<string, number>();
  let nextEpoch = 0;
  return {
    grant({ scope }): number {
      const key = syncScopeKey({ scope: normalizeSyncScope({ scope }) });
      nextEpoch += 1;
      epochs.set(key, nextEpoch);
      return nextEpoch;
    },
    revoke({ scope }): void {
      epochs.delete(syncScopeKey({ scope: normalizeSyncScope({ scope }) }));
    },
    currentEpoch({ scope }): number | null {
      return epochs.get(syncScopeKey({ scope: normalizeSyncScope({ scope }) })) ?? null;
    },
  };
}
