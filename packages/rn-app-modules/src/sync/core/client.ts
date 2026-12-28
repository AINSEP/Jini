/**
 * @file The scoped sync client: the replication protocol over injected host ports.
 *
 * The client owns no storage, transport or transaction. It validates input, freezes a mutation
 * before dispatch, and delegates every commit to a host that re-checks the grant *inside* the
 * transaction. A result captured under a signed-out or re-granted session is therefore discarded
 * by the host, never applied.
 *
 * Optimistic head model: a local write advances the head revision immediately and queues a
 * mutation whose `baseRevision` is the revision the caller edited against. A base at or below the
 * optimistic head is queued on purpose so the server can answer a stale base with a typed
 * conflict; only a base ahead of the head is refused locally. A dispatched mutation's payload is
 * never rewritten; a later edit is a new mutation with its own id. A server conflict rolls the
 * head back to the server's record while keeping the pending edit in the queue.
 *
 * Conflict resolution is explicit: a conflicted mutation is terminal and is never dispatched
 * again. The caller resolves it by writing the edit again against the server head the conflict
 * exposed, which is a new mutation with a new id. Automatic retry would rewrite a frozen payload,
 * so it is deliberately not offered here.
 */
import type { IdGenerator } from '@jini-ai/core/primitives';
import type {
  ChangePage, LocalWrite, PullResult, PushResult, QueuedMutation, SyncCycleResult, SyncGrant,
  SyncRecord, SyncScope, SyncStatus, SyncWriteResult,
} from './contracts.js';
import { SyncCursorError, SyncInputError, SyncScopeDeniedError } from './errors.js';
import { snapshotRecord, snapshotValue, syncMutationFingerprint } from './fingerprint.js';
import { isCurrentGrant, type SyncGrantAuthorization, type SyncLocalHost, type SyncServerHost } from './ports.js';
import { normalizeSyncScope, sameSyncScope } from './scope.js';

/** The member-facing surface. Every method is scoped to the client's own grant. */
export interface DataSync<T> {
  readonly scope: SyncScope;
  /** The current head for one id, or `null`. */
  get(required: { id: string }): Promise<SyncRecord<T> | null>;
  /** Applies an edit locally and queues one mutation. */
  write(required: LocalWrite<T>): Promise<SyncWriteResult<T>>;
  /** Dispatches every pending mutation, then applies the answers under the same grant. */
  push(): Promise<PushResult<T>>;
  /** Pulls ordered changes (or a resnapshot) after the saved cursor. */
  pull(required?: { cursor?: string | null }): Promise<PullResult<T>>;
  /** One push followed by one pull. */
  syncNow(): Promise<SyncCycleResult<T>>;
  /** A read-only view of the client's state for this scope. */
  status(): Promise<SyncStatus>;
  /** Starts or re-grants a session. The epoch must be fresh and strictly higher than the last. */
  signIn(required: { grant: SyncGrant }): Promise<void>;
  /** Ends access: clears local data and the cursor for the scope. */
  signOut(): Promise<void>;
}

/** What a client needs from its host. */
export interface DataSyncDependencies<T> {
  readonly local: SyncLocalHost<T>;
  readonly server: SyncServerHost<T>;
  readonly authorization: SyncGrantAuthorization;
  readonly newId: IdGenerator;
  readonly scope: SyncScope;
}

function requiredText({ value, field }: { value: unknown; field: string }): string {
  if (typeof value !== 'string') throw new SyncInputError({ message: `${field} must be a non-empty string` });
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new SyncInputError({ message: `${field} must be a non-empty string` });
  return trimmed;
}

function requiredBase({ value }: { value: number | null | undefined }): number {
  if (value === undefined || value === null) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw new SyncInputError({ message: 'baseRevision must be a non-negative integer' });
  return value;
}

interface ActiveSession<T> {
  readonly required: DataSyncDependencies<T>;
  readonly scope: SyncScope;
  readonly activeGrant: () => SyncGrant;
}

function createReplication<T>({ required, scope, activeGrant }: ActiveSession<T>): Pick<DataSync<T>, 'push' | 'pull'> {
  /** A cursor saved under another epoch is not resumable after a re-login. */
  async function resumableCursor({ requested, current }: { requested: string | null | undefined; current: SyncGrant }): Promise<string | null> {
    const stored = await required.local.readCursor({ scope });
    if (stored.epoch !== null && stored.epoch !== current.epoch) return null;
    if (requested !== undefined) return requested;
    return stored.cursor;
  }

  async function pullWith({ current, cursor: from }: { current: SyncGrant; cursor: string | null }): Promise<PullResult<T>> {
    let page: ChangePage<T>;
    try {
      page = await required.server.pull({ grant: current, cursor: from });
    } catch (error) {
      if (!(error instanceof SyncCursorError)) throw error;
      const snapshot = await required.server.snapshot({ grant: current });
      const saved = await required.local.saveSnapshot({ grant: current, records: snapshot.records, cursor: snapshot.cursor });
      // A discarded snapshot persisted nothing, so it must not report a cursor a caller could
      // resume from: hand back the prior stored cursor, which is what is still on disk.
      const cursor = saved ? snapshot.cursor : (await required.local.readCursor({ scope })).cursor;
      return { changes: [], cursor, hasMore: false, discarded: !saved, resnapshot: true };
    }
    const applied = await required.local.applyChanges({ grant: current, changes: page.changes, cursor: page.cursor });
    // Same rule for an ordinary page: a discarded page advanced no cursor.
    const cursor = applied ? page.cursor : (await required.local.readCursor({ scope })).cursor;
    return { changes: applied ? page.changes : [], cursor, hasMore: page.hasMore, discarded: !applied, resnapshot: false };
  }

  return {
    async push(): Promise<PushResult<T>> {
      const current = activeGrant();
      const queue = await required.local.listQueue({ scope });
      const pending = queue.filter(entry => entry.status === 'pending');
      if (pending.length === 0) {
        const cursor = await resumableCursor({ current, requested: undefined });
        return { results: [], cursor, discarded: false };
      }
      // Freeze each payload before it leaves the device. A dispatched payload is never rewritten.
      const dispatched: QueuedMutation<T>[] = [];
      for (const entry of pending) dispatched.push(await required.local.markDispatched({ grant: current, mutationId: entry.mutationId }));
      const answer = await required.server.push({ grant: current, mutations: dispatched });
      // A push acknowledges only this batch. Its high-water may include changes we never pulled.
      const applied = await required.local.applyPush({ grant: current, results: answer.results });
      const cursor = await resumableCursor({ current, requested: undefined });
      return { results: answer.results, cursor, discarded: !applied };
    },
    async pull(request = {}): Promise<PullResult<T>> {
      const current = activeGrant();
      const cursor = await resumableCursor({ requested: request.cursor, current });
      return pullWith({ current, cursor });
    },
  };
}

function createWriter<T>({ required, scope, activeGrant }: ActiveSession<T>): DataSync<T>['write'] {
  const writes = new Map<string, Promise<void>>();
  return async function write(request: LocalWrite<T>): Promise<SyncWriteResult<T>> {
    const current = activeGrant();
    const id = requiredText({ value: request.id, field: 'id' });
    const requestedBase = request.baseRevision;
    // Capture the edit before a slow storage read lets the caller change its input.
    // Snapshot before committing: the caller keeps its object, but the queued mutation and the
    // optimistic head hold a frozen deep copy, so a later caller mutation cannot rewrite a
    // payload whose fingerprint was already taken. Taken before the storage read, which can be
    // slow enough for the caller to change its input. The queue
    // and optimistic head hold a frozen copy whose contents match the original fingerprint.
    const value = snapshotValue({ value: request.value });
    const fingerprint = syncMutationFingerprint({ value });
    // Serialize read-through-commit for one record, keeping unrelated ids independent.
    const previous = writes.get(id);
    const pending = (async () => {
      if (previous) await previous;
      const head = await required.local.readRecord({ scope, id });
      const headRevision = head?.revision ?? 0;
      const baseRevision = requiredBase({ value: requestedBase === undefined ? head?.revision ?? null : requestedBase });
      // Only a base ahead of the optimistic head is impossible locally. A base at or below it is
      // queued on purpose: the server owns the authoritative revision and answers a stale base with
      // a typed conflict, which is exactly the scenario a single client must be able to produce.
      if (baseRevision > headRevision) {
        throw new SyncInputError({ message: `baseRevision ${baseRevision} is ahead of the local revision ${headRevision}` });
      }
      const mutationId = requiredText({ value: required.newId.newId(), field: 'mutationId' });
      // The optimistic head always advances from the local head, never backwards to a stale base.
      const record: SyncRecord<T> = {
        id, value, revision: headRevision + 1, deleted: false,
      };
      const mutation: QueuedMutation<T> = {
        mutationId, scope, grantEpoch: current.epoch, id, value,
        baseRevision, fingerprint, dispatched: false, status: 'pending', message: null,
      };
      const commit = await required.local.commitWrite({ grant: current, record, mutation });
      return Object.freeze({
        mutationId,
        status: commit.mutation.status,
        record: snapshotRecord({ record: commit.record }),
      });
    })();
    // A failed write must release the next edit without hiding the error from its caller.
    const settled = pending.then(() => undefined, () => undefined);
    writes.set(id, settled);
    try {
      return await pending;
    } finally {
      if (writes.get(id) === settled) writes.delete(id);
    }
  };
}

/**
 * Creates a scoped sync client. The scope is fixed at construction; no method accepts another
 * app, environment, actor or target.
 *
 * @example
 * const client = createDataSync({ local, server, authorization, newId, scope });
 * await client.signIn({ grant });
 * await client.write({ id: 'note-1', value: { body: 'hi' } });
 * await client.syncNow();
 * @complexity O(1) construction; each call delegates to its host ports.
 */
export function createDataSync<T>(required: DataSyncDependencies<T>): DataSync<T> {
  const scope = normalizeSyncScope({ scope: required.scope });
  /** The grant of the current session. `null` after sign-out. */
  let grant: SyncGrant | null = null;
  /** The highest epoch this client has accepted, so a re-used epoch is refused. */
  let lastEpoch = 0;

  function activeGrant(): SyncGrant {
    if (grant === null) throw new SyncScopeDeniedError({ message: 'No active sync session; sign in first.' });
    return grant;
  }

  /**
   * The grant for a read: an ended or superseded session must not serve cached records. This is
   * the same epoch check the host commits use, so a revoked authority invalidates reads before a
   * `clearScope` has run, not only after it.
   */
  function readableGrant(): SyncGrant {
    const current = activeGrant();
    if (!isCurrentGrant({ authorization: required.authorization, grant: current })) {
      throw new SyncScopeDeniedError({ message: 'The sync grant is no longer current; cached data is not readable.' });
    }
    return current;
  }

  const session = { required, scope, activeGrant };
  const client: DataSync<T> = {
    scope,
    async get(request) {
      readableGrant();
      const id = requiredText({ value: request.id, field: 'id' });
      const record = await required.local.readRecord({ scope, id });
      return record === null ? null : snapshotRecord({ record });
    },
    write: createWriter(session),
    ...createReplication(session),
    async syncNow(): Promise<SyncCycleResult<T>> {
      const push = await client.push();
      const pull = await client.pull();
      return { push, pull };
    },
    async status(): Promise<SyncStatus> {
      const queue = await required.local.listQueue({ scope });
      const stored = await required.local.readCursor({ scope });
      const failures = queue.filter(entry => entry.status !== 'pending');
      // A cursor is only meaningful under the epoch it was saved with. After sign-out or a
      // re-login it is not resumable, so status reports it as absent rather than stale-resumable.
      const cursor = stored.cursor !== null && stored.epoch === (grant === null ? null : grant.epoch)
        ? stored.cursor
        : null;
      return Object.freeze({
        scope,
        grantEpoch: grant === null ? null : grant.epoch,
        pending: queue.filter(entry => entry.status === 'pending').length,
        cursor,
        lastError: failures.length === 0 ? null : failures[failures.length - 1]!.message,
      });
    },
    async signIn(request): Promise<void> {
      const next = request.grant;
      if (!sameSyncScope({ left: next.scope, right: scope })) {
        throw new SyncScopeDeniedError({ message: 'The grant names another sync scope.' });
      }
      if (!Number.isSafeInteger(next.epoch) || next.epoch <= lastEpoch) {
        throw new SyncScopeDeniedError({ message: 'A grant epoch must be fresh and strictly higher than the last used epoch.' });
      }
      lastEpoch = next.epoch;
      grant = Object.freeze({ scope, epoch: next.epoch });
    },
    async signOut(): Promise<void> {
      grant = null;
      await required.local.clearScope({ scope });
    },
  };
  return client;
}
