/**
 * @file Grant epochs and feed cursors for one host session.
 *
 * A grant is valid only inside the epoch it was made in. Revoking a partition bumps its epoch,
 * so a client created before the revocation can never resume - it must reconnect and be
 * authorized afresh. Granting again does not lower the epoch: the old client stays stale by
 * design, and only a client created after the new grant carries the new epoch.
 *
 * There is deliberately no authorization cache here. Every operation asks the host, so a
 * permission withdrawn at the host takes effect on the next call without a revocation
 * round-trip; the epoch only fences work that is already in flight.
 */

/** One grant state per client partition. */
interface GrantState {
  readonly epoch: number;
  readonly revoked: boolean;
}

/** The shared state of one host session: grant epochs and feed cursors. */
export interface SettingsSession {
  epoch(required: { partitionKey: string }): number;
  isRevoked(required: { partitionKey: string }): boolean;
  /** Invalidates the partition's epoch and denies reuse until granted again. */
  revoke(required: { partitionKey: string }): void;
  /** Re-opens a revoked partition for a fresh authorization; the epoch advances and the cursor is kept. */
  grant(required: { partitionKey: string }): void;
  cursor(required: { partitionKey: string }): number | null;
  saveCursor(required: { partitionKey: string; seq: number }): void;
}

/**
 * Creates an empty session. A host shares one instance across every client of the same app so a
 * revocation in one view invalidates the in-flight work of all of them.
 *
 * @example const session = createSettingsSession();
 * @complexity O(1) per operation.
 */
export function createSettingsSession(): SettingsSession {
  const grants = new Map<string, GrantState>();
  const cursors = new Map<string, number>();
  const grant = (required: { partitionKey: string }): GrantState =>
    grants.get(required.partitionKey) ?? { epoch: 0, revoked: false };
  return {
    epoch: ({ partitionKey }) => grant({ partitionKey }).epoch,
    isRevoked: ({ partitionKey }) => grant({ partitionKey }).revoked,
    revoke: ({ partitionKey }) => {
      const current = grant({ partitionKey });
      grants.set(partitionKey, { epoch: current.epoch + 1, revoked: true });
    },
    grant: ({ partitionKey }) => {
      const current = grant({ partitionKey });
      grants.set(partitionKey, current.revoked
        ? { epoch: current.epoch + 1, revoked: false }
        : current);
    },
    cursor: ({ partitionKey }) => cursors.get(partitionKey) ?? null,
    saveCursor: ({ partitionKey, seq }) => { cursors.set(partitionKey, seq); },
  };
}
