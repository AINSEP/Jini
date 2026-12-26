/**
 * @file A deterministic in-memory local host for the Sync fixture.
 *
 * Every mutating method is one simulated transaction: it re-checks the grant epoch first, builds
 * a draft, runs its checkpoints, and only swaps the draft in at the very end. An injected fault
 * therefore leaves the prior state exactly as it was, which the behavioral tests prove.
 *
 * Stored and returned records are frozen snapshots. A caller mutating a returned record throws
 * instead of corrupting the store.
 */
import type { PushMutationResult, QueuedMutation, SyncChange, SyncGrant, SyncRecord, SyncScope } from '../core/contracts.js';
import { SyncScopeDeniedError } from '../core/errors.js';
import { snapshotRecord } from '../core/fingerprint.js';
import type { LocalWriteCommit, StoredCursor, SyncGrantAuthorization, SyncLocalHost } from '../core/ports.js';
import { normalizeSyncScope, syncScopeKey } from '../core/scope.js';
import type { FaultInjector } from './faults.js';
import type { SyncBarrier } from './barrier.js';

interface ScopeState<T> {
  readonly records: Map<string, SyncRecord<T>>;
  readonly optimistic: Map<string, string>;
  readonly queue: Map<string, QueuedMutation<T>>;
  /** Mutation ids in dispatch order, oldest first. */
  readonly order: string[];
  cursor: string | null;
  cursorEpoch: number | null;
}

function emptyScope<T>(): ScopeState<T> {
  return { optimistic: new Map(), records: new Map(), queue: new Map(), order: [], cursor: null, cursorEpoch: null };
}

function cloneScope<T>(state: ScopeState<T>): ScopeState<T> {
  return {
    optimistic: new Map(state.optimistic),
    records: new Map(state.records), queue: new Map(state.queue), order: [...state.order],
    cursor: state.cursor, cursorEpoch: state.cursorEpoch,
  };
}

/** Options for {@link createInMemoryLocalHost}. */
export interface InMemoryLocalHostOptions {
  readonly authorization: SyncGrantAuthorization;
  readonly faults?: FaultInjector;
  /** Holds a chosen commit at a real `await` so a test can sign out mid-flight. */
  readonly barrier?: SyncBarrier;
}

type ScopeAccess<T> = Pick<SyncLocalHost<T>, 'readRecord' | 'listRecords' | 'readCursor' | 'listQueue' | 'clearScope'>;

/** Keep scope storage and its epoch fences together, including the sign-out operation. */
function createScopeStore<T>(required: InMemoryLocalHostOptions) {
  const scopes = new Map<string, ScopeState<T>>();
  /**
   * The highest epoch a scope was signed out at. A grant at or below it is refused until a
   * strictly higher epoch is granted, so an in-flight commit captured before sign-out cannot
   * write back into the cleared scope even when the authority was never explicitly revoked.
   */
  const endedEpochs = new Map<string, number>();

  function readState({ scope }: { scope: SyncScope }): ScopeState<T> | undefined {
    return scopes.get(syncScopeKey({ scope }));
  }
  function writeState({ scope }: { scope: SyncScope }): ScopeState<T> {
    const key = syncScopeKey({ scope });
    let state = scopes.get(key);
    if (!state) { state = emptyScope<T>(); scopes.set(key, state); }
    return state;
  }
  /** The highest epoch this host has ever observed a grant carry, per scope. */
  const seenEpochs = new Map<string, number>();
  function noteSeen({ grant }: { grant: SyncGrant }): void {
    const key = syncScopeKey({ scope: grant.scope });
    if (grant.epoch > (seenEpochs.get(key) ?? 0)) seenEpochs.set(key, grant.epoch);
  }
  /** The one gate: the grant must be the scope's current epoch, checked inside the commit. */
  function authorized({ grant }: { grant: SyncGrant }): boolean {
    const key = syncScopeKey({ scope: grant.scope });
    const ended = endedEpochs.get(key) ?? 0;
    if (grant.epoch <= ended) return false;
    if (required.authorization.currentEpoch({ scope: grant.scope }) !== grant.epoch) return false;
    noteSeen({ grant });
    return true;
  }

  const access: ScopeAccess<T> = {
    async readRecord({ scope: rawScope, id }): Promise<SyncRecord<T> | null> {
      const record = readState({ scope: normalizeSyncScope({ scope: rawScope }) })?.records.get(id);
      return record === undefined ? null : snapshotRecord({ record });
    },
    async listRecords({ scope: rawScope }): Promise<readonly SyncRecord<T>[]> {
      const state = readState({ scope: normalizeSyncScope({ scope: rawScope }) });
      return state === undefined ? [] : [...state.records.values()].map(record => snapshotRecord({ record }));
    },
    async readCursor({ scope: rawScope }): Promise<StoredCursor> {
      const state = readState({ scope: normalizeSyncScope({ scope: rawScope }) });
      return Object.freeze({ cursor: state?.cursor ?? null, epoch: state?.cursorEpoch ?? null });
    },
    async listQueue({ scope: rawScope }): Promise<readonly QueuedMutation<T>[]> {
      const state = readState({ scope: normalizeSyncScope({ scope: rawScope }) });
      // Filter by the live queue: a settled mutation is removed from both `queue` and `order`,
      // but a defensive filter here means a stale order id can never surface as a `{}` ghost.
      return state === undefined
        ? []
        : state.order.filter(id => state.queue.has(id)).map(id => Object.freeze({ ...state.queue.get(id)! }));
    },
    async clearScope({ scope: rawScope }): Promise<void> {
      const scope = normalizeSyncScope({ scope: rawScope });
      const key = syncScopeKey({ scope });
      // End every epoch this scope has ever carried, whether or not the authority was revoked
      // first: a commit captured before sign-out is refused until a strictly higher epoch arrives.
      const current = required.authorization.currentEpoch({ scope }) ?? 0;
      const ended = Math.max(endedEpochs.get(key) ?? 0, seenEpochs.get(key) ?? 0, current);
      if (ended > 0) endedEpochs.set(key, ended);
      scopes.delete(key);
    },
  };
  return { access, authorized, scopes, writeState };
}

/**
 * Creates an empty local host. Scopes are fully isolated: one instance can hold two actors, two
 * targets and every app and environment without a record crossing partitions.
 *
 * @example
 * const local = createInMemoryLocalHost({ authorization });
 * @complexity O(1) per mutation; O(queue length) per queue read.
 */
export function createInMemoryLocalHost<T>(required: InMemoryLocalHostOptions): SyncLocalHost<T> {
  const { access, authorized, scopes, writeState } = createScopeStore<T>(required);
  const { faults, barrier } = required;
  return {
    ...access,
    async commitWrite({ grant, record, mutation }): Promise<LocalWriteCommit<T>> {
      await barrier?.pass('local.commitWrite');
      if (!authorized({ grant })) throw new SyncScopeDeniedError();
      if (syncScopeKey({ scope: mutation.scope }) !== syncScopeKey({ scope: grant.scope })) {
        throw new SyncScopeDeniedError();
      }
      if (record.id !== mutation.id) {
        throw new SyncScopeDeniedError({ message: 'Record id does not match mutation id.' });
      }
      const state = cloneScope(writeState({ scope: grant.scope }));
      state.records.set(record.id, snapshotRecord({ record }));
      state.optimistic.set(record.id, mutation.mutationId);
      faults?.checkpoint('local.commitWrite.record');
      state.queue.set(mutation.mutationId, Object.freeze({ ...mutation }));
      state.order.push(mutation.mutationId);
      faults?.checkpoint('local.commitWrite.queue');
      scopes.set(syncScopeKey({ scope: grant.scope }), state);
      return Object.freeze({
        record: snapshotRecord({ record }),
        mutation: Object.freeze({ ...mutation }),
      });
    },
    async markDispatched({ grant, mutationId }): Promise<QueuedMutation<T>> {
      await barrier?.pass('local.markDispatched');
      if (!authorized({ grant })) throw new SyncScopeDeniedError();
      const state = writeState({ scope: grant.scope });
      const entry = state.queue.get(mutationId);
      if (!entry) throw new SyncScopeDeniedError({ message: 'No such mutation in this sync scope.' });
      // A dispatched payload is frozen: re-dispatch returns the same entry unchanged.
      if (entry.dispatched) return Object.freeze({ ...entry });
      const next: QueuedMutation<T> = Object.freeze({ ...entry, dispatched: true });
      state.queue.set(mutationId, next);
      return Object.freeze({ ...next });
    },
    async applyPush({ grant, results }): Promise<boolean> {
      await barrier?.pass('local.applyPush');
      if (!authorized({ grant })) return false;
      const state = cloneScope(writeState({ scope: grant.scope }));
      for (const result of results) applyPushResult({ state, result });
      faults?.checkpoint('local.applyPush.beforeCursor');
      scopes.set(syncScopeKey({ scope: grant.scope }), state);
      return true;
    },
    async applyChanges({ grant, changes, cursor }): Promise<boolean> {
      await barrier?.pass('local.applyChanges');
      if (!authorized({ grant })) return false;
      const state = cloneScope(writeState({ scope: grant.scope }));
      for (const change of changes) applyChange({ state, change });
      faults?.checkpoint('local.applyChanges.beforeCursor');
      state.cursor = cursor;
      state.cursorEpoch = grant.epoch;
      scopes.set(syncScopeKey({ scope: grant.scope }), state);
      return true;
    },
    async saveSnapshot({ grant, records, cursor }): Promise<boolean> {
      await barrier?.pass('local.saveSnapshot');
      if (!authorized({ grant })) return false;
      const state = cloneScope(writeState({ scope: grant.scope }));
      const prior = new Map(state.records);
      state.records.clear();
      for (const record of records) state.records.set(record.id, snapshotRecord({ record }));
      // Keep unacknowledged edits visible until the server settles them.
      for (const id of state.optimistic.keys()) {
        const head = prior.get(id);
        const remote = state.records.get(id);
        if (head && (!remote || head.revision >= remote.revision)) state.records.set(id, head);
        else state.optimistic.delete(id);
      }
      faults?.checkpoint('local.saveSnapshot.beforeCursor');
      state.cursor = cursor;
      state.cursorEpoch = grant.epoch;
      scopes.set(syncScopeKey({ scope: grant.scope }), state);
      return true;
    },
  };
}

/**
 * Applies one ordered change to a draft. A tombstone keeps the id with `deleted: true`.
 *
 * Changes arrive in server order, but a delayed or replayed page can carry an older change after
 * a newer one. A change at or below the stored revision is ignored, so a tombstone is never
 * resurrected by a stale non-tombstone change and a stale tombstone never deletes a newer record.
 */
function applyChange<T>({ state, change }: { state: ScopeState<T>; change: SyncChange<T> }): void {
  const existing = state.records.get(change.id);
  if (existing !== undefined && change.revision <= existing.revision) return;
  state.optimistic.delete(change.id);
  if (change.deleted) {
    state.records.set(change.id, Object.freeze({
      id: change.id, value: (change.value as T), revision: change.revision, deleted: true,
    }));
    return;
  }
  state.records.set(change.id, Object.freeze({
    id: change.id, value: change.value as T, revision: change.revision, deleted: false,
  }));
}

/**
 * Applies one push result to a draft. A settled id leaves the queue and `order` together; a
 * conflict keeps the pending edit but follows the server head; any other status flags it failed.
 * A result for an id no longer queued is ignored.
 */
function applyPushResult<T>({ state, result }: { state: ScopeState<T>; result: PushMutationResult<T> }): void {
  const entry = state.queue.get(result.mutationId);
  if (!entry || entry.status !== 'pending') return;
  // A delayed answer settles its queue entry even if a newer write or pull owns the head.
  if (state.optimistic.get(entry.id) === result.mutationId) {
    state.optimistic.delete(entry.id);
    if (result.record) state.records.set(entry.id, snapshotRecord({ record: result.record }));
  }
  if (result.status === 'applied' || result.status === 'duplicate') {
    state.queue.delete(result.mutationId);
    // Keep `order` in step with `queue` so a settled id is never listed again.
    const index = state.order.indexOf(result.mutationId);
    if (index !== -1) state.order.splice(index, 1);
  } else if (result.status === 'conflict') {
    // The pending edit is preserved; the head follows the server and the entry is flagged.
    state.queue.set(result.mutationId, Object.freeze({ ...entry, status: 'conflict', message: result.message }));
  } else {
    state.queue.set(result.mutationId, Object.freeze({ ...entry, status: 'failed', message: result.message }));
  }
}
