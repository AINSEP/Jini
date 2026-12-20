import type { GrantKey } from '../issuance.js';
import { grantStorageError, type HostedGrantWriter, type StoredGrant } from './oauth-row-writes.js';

export interface HostedGrantSnapshot {
  grant: StoredGrant;
  epoch: number;
  leaseUntilMs: number | null;
  /** Epoch that durably marked the current refresh as sent, if any. */
  rotationEpoch?: number | undefined;
  /** Durable proof that every unversioned writer is excluded for this exact key. */
  legacyWritesExcluded: boolean;
}

export interface HostedGrantTransactions {
  /**
   * Serialize with all grant and edit writes, and commit the returned snapshot atomically.
   * The key must match the full current grant identity, including the server incarnation.
   * A null result leaves the row untouched. A null input means the key is no longer current.
   * The callback needs the database's time, sampled after taking the writer lock.
   */
  update(
    key: GrantKey, change: (snapshot: HostedGrantSnapshot | null, nowMs: number) => HostedGrantSnapshot | null,
  ): Promise<boolean>;
  read(key: GrantKey): Promise<StoredGrant>;
}

const leaseMs = 30_000;
const renewMs = leaseMs / 3;

function live(snapshot: HostedGrantSnapshot | null, epoch: number, nowMs: number): snapshot is HostedGrantSnapshot {
  return snapshot !== null && snapshot.legacyWritesExcluded && snapshot.epoch === epoch
    && snapshot.leaseUntilMs !== null && snapshot.leaseUntilMs > nowMs;
}

async function claim(store: HostedGrantTransactions, key: GrantKey): Promise<number> {
  let epoch = 0;
  const acquired = await store.update(key, (snapshot, nowMs) => {
    // Keep cutover disabled unless the store can prove durable exclusion.
    if (!snapshot?.legacyWritesExcluded) return null;
    // Never wrap the epoch or replace a lease another worker can still use.
    if (snapshot.epoch >= Number.MAX_SAFE_INTEGER || (snapshot.leaseUntilMs ?? nowMs) > nowMs) return null;
    epoch = snapshot.epoch + 1;
    return { ...snapshot, epoch, leaseUntilMs: nowMs + leaseMs };
  });
  if (!acquired) {
    throw Object.assign(new Error('Hosted OAuth grant lease is unavailable.'), { code: 'OAUTH_GRANT_LEASE_UNAVAILABLE' });
  }
  return epoch;
}

function renewWhileHeld(store: HostedGrantTransactions, key: GrantKey, epoch: number): () => Promise<void> {
  let stopped = false;
  let pending: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout>;
  function schedule(): void {
    timer = setTimeout(() => {
      pending = store.update(key, (snapshot, nowMs) =>
        live(snapshot, epoch, nowMs) ? { ...snapshot, leaseUntilMs: nowMs + leaseMs } : null,
      ).then(renewed => {
        // An expired or superseded lease cannot be renewed by the old worker.
        if (renewed && !stopped) schedule();
      }, () => {
        // Stop on storage failure. Future writes still have to prove a live epoch in the store.
      });
    }, renewMs);
    timer.unref();
  }
  schedule();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await pending;
  };
}

function isInFlight(grant: StoredGrant): boolean {
  return grant.kind === 'sealed' && grant.state === 'in-flight';
}

function replaceGrant(snapshot: HostedGrantSnapshot, epoch: number, grant: StoredGrant | null): HostedGrantSnapshot | null {
  // The caller's CAS also has to succeed before any persisted fields change.
  if (grant === null) return null;
  // Only the worker that started a rotation can publish its result. A later worker
  // must leave the marker in place or explicitly revoke before authorizing again.
  if (isInFlight(snapshot.grant) && grant.kind === 'sealed' && snapshot.rotationEpoch !== epoch) return null;
  return { ...snapshot, grant, rotationEpoch: isInFlight(grant) ? epoch : undefined };
}

/** Put epoch acquisition, renewal, release and the grant CAS under the host's writer transaction. */
export function createTransactionalHostedGrantWriter(transactions: HostedGrantTransactions): HostedGrantWriter {
  const store: HostedGrantTransactions = {
    read: key => transactions.read(key),
    async update(key, change) {
      try {
        return await transactions.update(key, change);
      } catch {
        // A driver or application adapter may include bound values in its exception.
        throw grantStorageError();
      }
    },
  };
  return {
    read: key => store.read(key),
    async exclusive(key, work) {
      const epoch = await claim(store, key);
      const stop = renewWhileHeld(store, key, epoch);
      try {
        return await work(epoch);
      } finally {
        await stop();
        await store.update(key, snapshot => {
          // A late release must leave the newer holder's lease untouched.
          if (snapshot?.epoch !== epoch) return null;
          return { ...snapshot, leaseUntilMs: null };
        });
      }
    },
    compareAndWrite: (key, epoch, decide) => store.update(key, (snapshot, nowMs) => {
      // Check eligibility and the epoch inside the same transaction as the grant CAS.
      if (!live(snapshot, epoch, nowMs)) return null;
      return replaceGrant(snapshot, epoch, decide(snapshot.grant));
    }),
  };
}
