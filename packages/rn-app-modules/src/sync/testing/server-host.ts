/**
 * @file A deterministic in-memory server host for the Sync fixture: the authoritative replica.
 *
 * A push is one simulated batch transaction. Each mutation is authorized, deduplicated by its
 * receipt, revision-checked, and then its record, receipt and ordered change are staged together.
 * A fault at any checkpoint throws before the batch is swapped in, so the whole batch rolls back
 * and nothing from it is visible.
 *
 * The change feed is ordered and resumable per scope. A cursor carries its scope and sequence, so
 * a cursor from another scope or one older than the retained window is refused and the client must
 * resnapshot.
 */
import type {
  ChangePage, PushMutationResult, QueuedMutation, ServerPushResult, SnapshotPage, SyncChange,
  SyncGrant, SyncRecord,
} from '../core/contracts.js';
import { SyncCursorError, SyncMutationConflictError, SyncScopeDeniedError } from '../core/errors.js';
import { snapshotRecord, snapshotValue, syncMutationFingerprint } from '../core/fingerprint.js';
import type { SyncGrantAuthorization, SyncServerHost } from '../core/ports.js';
import { normalizeSyncScope, syncScopeKey } from '../core/scope.js';
import type { FaultInjector } from './faults.js';

interface ChangeEntry<T> {
  readonly sequence: number;
  readonly change: SyncChange<T>;
}

interface MutationReceipt<T> {
  readonly fingerprint: string;
  readonly id: string;
  readonly baseRevision: number;
  readonly record: SyncRecord<T>;
  readonly change: SyncChange<T>;
}

interface ServerScopeState<T> {
  readonly records: Map<string, SyncRecord<T>>;
  /** Mutation id -> the accepted payload identity and its original change. */
  readonly receipts: Map<string, MutationReceipt<T>>;
  readonly changes: ChangeEntry<T>[];
  /** The lowest sequence still retained; a cursor below it has expired. */
  nextRetained: number;
  nextSequence: number;
}

function emptyScope<T>(): ServerScopeState<T> {
  return { records: new Map(), receipts: new Map(), changes: [], nextRetained: 1, nextSequence: 1 };
}

/** A cursor is `[scopeKey, sequence]`; it never resumes another scope's feed. */
function encodeCursor({ scopeKey, sequence }: { scopeKey: string; sequence: number }): string {
  return JSON.stringify([scopeKey, sequence]);
}

function decodeCursor({ cursor }: { cursor: string }): { scopeKey: string; sequence: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    throw new SyncCursorError({ cursor, message: 'invalid cursor: it is not a sync cursor' });
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'number') {
    throw new SyncCursorError({ cursor, message: 'invalid cursor: it is not a sync cursor' });
  }
  return { scopeKey: parsed[0], sequence: parsed[1] };
}

/** Options for {@link createInMemoryServerHost}. */
export interface InMemoryServerHostOptions {
  readonly authorization: SyncGrantAuthorization;
  readonly faults?: FaultInjector;
  /** How many changes stay resumable; an older cursor expires. Defaults to 1000. */
  readonly retention?: number;
  /** Changes per pull page. Defaults to 100. */
  readonly pageSize?: number;
}

/**
 * Creates an empty server host for one or more scopes.
 *
 * @example
 * const server = createInMemoryServerHost({ authorization, retention: 2 });
 * @complexity O(1) per mutation; O(page size) per pull.
 */
export function createInMemoryServerHost<T>(required: InMemoryServerHostOptions): SyncServerHost<T> {
  const scopes = new Map<string, ServerScopeState<T>>();
  const faults = required.faults;
  const retention = required.retention ?? 1000;
  const pageSize = required.pageSize ?? 100;

  function readState({ scope }: { scope: SyncGrant }): ServerScopeState<T> | undefined {
    return scopes.get(syncScopeKey({ scope: scope.scope }));
  }
  function authorized({ grant }: { grant: SyncGrant }): boolean {
    return required.authorization.currentEpoch({ scope: grant.scope }) === grant.epoch;
  }
  function highWater({ state }: { state: ServerScopeState<T> }): number {
    return state.nextSequence - 1;
  }

  return {
    async push({ grant, mutations }): Promise<ServerPushResult<T>> {
      if (!authorized({ grant })) throw new SyncScopeDeniedError();
      const scope = normalizeSyncScope({ scope: grant.scope });
      // Read without creating: a batch that rolls back must leave no empty scope behind.
      const stored = readState({ scope: grant }) ?? emptyScope<T>();
      // Draft: nothing is visible until the whole batch has passed its checkpoints.
      const draft: ServerScopeState<T> = {
        records: new Map(stored.records),
        receipts: new Map(stored.receipts),
        changes: [...stored.changes],
        nextRetained: stored.nextRetained,
        nextSequence: stored.nextSequence,
      };
      const results: PushMutationResult<T>[] = [];
      for (const mutation of mutations) {
        results.push(applyMutation({ draft, mutation, faults }));
      }
      // Retention: drop changes a resnapshot could cover anyway.
      while (draft.changes.length > 0 && draft.nextSequence - 1 - draft.changes[0]!.sequence >= retention) {
        draft.nextRetained = draft.changes[0]!.sequence + 1;
        draft.changes.shift();
      }
      scopes.set(syncScopeKey({ scope }), draft);
      return Object.freeze({
        results: Object.freeze(results),
        cursor: encodeCursor({ scopeKey: syncScopeKey({ scope }), sequence: highWater({ state: draft }) }),
      });
    },
    async pull({ grant, cursor }): Promise<ChangePage<T>> {
      if (!authorized({ grant })) throw new SyncScopeDeniedError();
      const scope = normalizeSyncScope({ scope: grant.scope });
      const scopeKey = syncScopeKey({ scope });
      const state = readState({ scope: grant }) ?? emptyScope<T>();
      let after = 0;
      if (cursor !== null) {
        const decoded = decodeCursor({ cursor });
        if (decoded.scopeKey !== scopeKey) throw new SyncCursorError({ cursor, message: 'invalid cursor: it belongs to another sync scope' });
        after = decoded.sequence;
      }
      if (after < state.nextRetained - 1) {
        throw new SyncCursorError({
          cursor: cursor ?? encodeCursor({ scopeKey, sequence: after }),
          message: 'cursor expired: resnapshot required',
        });
      }
      const remaining = state.changes.filter(entry => entry.sequence > after);
      const page = remaining.slice(0, pageSize);
      const next = page.length === 0 ? after : page[page.length - 1]!.sequence;
      return Object.freeze({
        changes: Object.freeze(page.map(entry => entry.change)),
        cursor: encodeCursor({ scopeKey, sequence: next }),
        hasMore: remaining.length > page.length,
      });
    },
    async snapshot({ grant }): Promise<SnapshotPage<T>> {
      if (!authorized({ grant })) throw new SyncScopeDeniedError();
      const scope = normalizeSyncScope({ scope: grant.scope });
      const state = readState({ scope: grant }) ?? emptyScope<T>();
      return Object.freeze({
        records: Object.freeze([...state.records.values()].map(record => snapshotRecord({ record }))),
        cursor: encodeCursor({ scopeKey: syncScopeKey({ scope }), sequence: highWater({ state }) }),
      });
    },
  };
}

/**
 * Stages one mutation into the draft and returns its result.
 *
 * Dedupe by id first: an exact replay returns the original change, a different fingerprint is a
 * conflict. A revision mismatch preserves the pending edit (the client keeps its queue entry).
 *
 * @complexity O(1) map operations plus one checkpoint per staged part.
 */
function applyMutation<T>(required: {
  draft: ServerScopeState<T>;
  mutation: QueuedMutation<T>;
  faults: FaultInjector | undefined;
}): PushMutationResult<T> {
  const { draft, mutation, faults } = required;
  // The server derives the fingerprint from the payload it actually received. Trusting the
  // caller's field would let a reused id carry a different value under the first fingerprint
  // and be answered as an exact replay instead of a conflict.
  const fingerprint = syncMutationFingerprint({ value: mutation.value });
  const prior = draft.receipts.get(mutation.mutationId);
  if (prior !== undefined) return replayOrConflict({ prior, mutation, fingerprint });
  const current = draft.records.get(mutation.id);
  const currentRevision = current?.revision ?? 0;
  if (mutation.baseRevision !== currentRevision) return conflictResult({ mutation, current, currentRevision });
  return stageMutation({ draft, mutation, fingerprint, currentRevision, faults });
}

/**
 * Answers a reused mutation id: an exact replay returns the originally accepted record and
 * change, while a different fingerprint, record id or base revision is a conflict.
 */
function replayOrConflict<T>({ prior, mutation, fingerprint }: {
  prior: MutationReceipt<T>;
  mutation: QueuedMutation<T>;
  fingerprint: string;
}): PushMutationResult<T> {
  if (prior.fingerprint !== fingerprint
    || prior.id !== mutation.id
    || prior.baseRevision !== mutation.baseRevision) {
    throw new SyncMutationConflictError({ mutationId: mutation.mutationId });
  }
  return Object.freeze({
    mutationId: mutation.mutationId, status: 'duplicate',
    record: snapshotRecord({ record: prior.record }),
    change: prior.change,
    message: null,
  });
}

/** A revision mismatch preserves the pending edit and returns the server head it raced. */
function conflictResult<T>({ mutation, current, currentRevision }: {
  mutation: QueuedMutation<T>;
  current: SyncRecord<T> | undefined;
  currentRevision: number;
}): PushMutationResult<T> {
  return Object.freeze({
    mutationId: mutation.mutationId, status: 'conflict',
    record: current ? snapshotRecord({ record: current }) : null, change: null,
    message: `base ${mutation.baseRevision} is not the server revision ${currentRevision}`,
  });
}

/** Stages the accepted record, its receipt and its ordered change together, then returns it. */
function stageMutation<T>({ draft, mutation, fingerprint, currentRevision, faults }: {
  draft: ServerScopeState<T>;
  mutation: QueuedMutation<T>;
  fingerprint: string;
  currentRevision: number;
  faults: FaultInjector | undefined;
}): PushMutationResult<T> {
  const value = snapshotValue({ value: mutation.value });
  const record: SyncRecord<T> = Object.freeze({
    id: mutation.id, value, revision: currentRevision + 1, deleted: false,
  });
  draft.records.set(record.id, record);
  faults?.checkpoint('server.push.mutation');
  const sequence = draft.nextSequence;
  draft.nextSequence += 1;
  const change: SyncChange<T> = Object.freeze({
    sequence, id: record.id, revision: record.revision, value: record.value, deleted: false,
  });
  draft.receipts.set(mutation.mutationId, Object.freeze({
    fingerprint, id: mutation.id, baseRevision: mutation.baseRevision, record, change,
  }));
  faults?.checkpoint('server.push.receipt');
  draft.changes.push(Object.freeze({ sequence, change }));
  faults?.checkpoint('server.push.change');
  return Object.freeze({
    mutationId: mutation.mutationId, status: 'applied', record: snapshotRecord({ record }),
    change, message: null,
  });
}
