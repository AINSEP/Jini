/**
 * @file The host ports the Sync core orchestrates. Every durable concern lives behind these:
 * SQLite, IndexedDB, Kysely, `@jini-ai/db/kernel`, transactions and schema ownership are the
 * host's, never this package's.
 *
 * Each method that mutates state is a single host transaction. The core never observes a
 * half-applied commit. Where a method applies an in-flight result, the host re-checks the exact
 * current scope and grant epoch *inside* that transaction, so a result captured under a signed-out
 * or re-granted session can never write.
 */
import type {
  ChangePage, PushMutationResult, QueuedMutation, ServerPushResult, SnapshotPage, SyncChange,
  SyncGrant, SyncRecord, SyncScope,
} from './contracts.js';

/**
 * The current grant epoch for a scope, or `null` when access has ended.
 *
 * A sign-in, re-grant or same-account re-login issues a strictly higher epoch. The authority is
 * consulted inside a host commit, never once before it, so a race between dispatch and commit
 * cannot let an old epoch through.
 */
export interface SyncGrantAuthorization {
  currentEpoch(required: { scope: SyncScope }): number | null;
}

/**
 * True only when the grant's epoch is exactly the scope's current epoch. A re-login for the same
 * account yields a new epoch, so an old in-flight grant is false here even though the account is
 * unchanged.
 *
 * @complexity O(1).
 */
export function isCurrentGrant(required: {
  authorization: SyncGrantAuthorization;
  grant: SyncGrant;
}): boolean {
  return required.authorization.currentEpoch({ scope: required.grant.scope }) === required.grant.epoch;
}

/** A cursor and the grant epoch it was saved under. A cursor from an older epoch is not resumable. */
export interface StoredCursor {
  readonly cursor: string | null;
  readonly epoch: number | null;
}

/** The local head plus the queue entry a write committed together. */
export interface LocalWriteCommit<T> {
  readonly record: SyncRecord<T>;
  readonly mutation: QueuedMutation<T>;
}

/**
 * The client-side host: one durable, scope-partitioned store per device.
 *
 * A host must:
 * - keep every lookup partitioned by the full scope (app, environment, actor, target);
 * - commit a local record and its queue entry in one transaction;
 * - re-check the grant inside every commit that applies an in-flight result and write nothing
 *   when it is no longer current;
 * - commit a snapshot and its cursor together;
 * - never mutate a dispatched mutation's payload.
 */
export interface SyncLocalHost<T> {
  /** The materialized head for one id, or `null`. Never creates state on a read. */
  readRecord(required: { scope: SyncScope; id: string }): Promise<SyncRecord<T> | null>;
  /** Every materialized head in the scope, for status and resnapshot comparison. */
  listRecords(required: { scope: SyncScope }): Promise<readonly SyncRecord<T>[]>;
  /** The saved cursor and the epoch it was saved under. */
  readCursor(required: { scope: SyncScope }): Promise<StoredCursor>;
  /**
   * One atomic commit: verify the grant is current, write the materialized head and enqueue the
   * mutation. Throws {@link SyncScopeDeniedError} and writes nothing when the grant is stale.
   */
  commitWrite(required: { grant: SyncGrant; record: SyncRecord<T>; mutation: QueuedMutation<T> }): Promise<LocalWriteCommit<T>>;
  /** The scope's queue in dispatch order (oldest first). */
  listQueue(required: { scope: SyncScope }): Promise<readonly QueuedMutation<T>[]>;
  /**
   * Freezes the mutation's payload before dispatch. Idempotent for an already-dispatched id; it
   * never changes a dispatched payload.
   */
  markDispatched(required: { grant: SyncGrant; mutationId: string }): Promise<QueuedMutation<T>>;
  /**
   * One atomic commit: verify the grant is current, apply each push result to the queue and heads,
   * leaving the pull cursor in place. Returns `false`, writing nothing, when the grant is no longer current.
   */
  applyPush(required: {
    grant: SyncGrant;
    results: readonly PushMutationResult<T>[];
  }): Promise<boolean>;
  /**
   * One atomic commit: verify the grant is current, apply ordered changes (including tombstones)
   * to the heads, and save the cursor. Returns `false`, writing nothing, when the grant is stale.
   */
  applyChanges(required: {
    grant: SyncGrant;
    changes: readonly SyncChange<T>[];
    cursor: string | null;
  }): Promise<boolean>;
  /**
   * One atomic commit: verify the grant is current, replace the heads with a full snapshot, and
   * save its cursor. Returns `false`, writing nothing, when the grant is stale.
   */
  saveSnapshot(required: {
    grant: SyncGrant;
    records: readonly SyncRecord<T>[];
    cursor: string | null;
  }): Promise<boolean>;
  /** Drops all local data and the cursor for a scope when access ends. */
  clearScope(required: { scope: SyncScope }): Promise<void>;
}

/**
 * The server-side host: the authoritative replica for a scope.
 *
 * A host must:
 * - authorize every mutation against the current grant epoch;
 * - commit an authorized mutation, its deduplication receipt and its ordered change together, or
 *   none of them;
 * - dedupe by mutation id, refusing a reused id with a different fingerprint, record id or base
 *   revision, with the fingerprint derived from the received payload rather than the caller's
 *   field, and answer an exact replay with the originally accepted record and change;
 * - reject a mutation whose base revision is not the current revision, writing nothing for it;
 * - keep an ordered, resumable change feed per scope with tombstones and a bounded retention.
 */
export interface SyncServerHost<T> {
  /**
   * Applies a batch. Each mutation's mutation, receipt and change commit atomically; a host fault
   * aborts the whole batch commit so nothing from it is visible.
   */
  push(required: { grant: SyncGrant; mutations: readonly QueuedMutation<T>[] }): Promise<ServerPushResult<T>>;
  /**
   * Ordered changes after the cursor. Throws {@link SyncCursorError} when the cursor belongs to
   * another scope or has expired below the retained window; the caller must resnapshot.
   * A null cursor starts at the beginning of history, and throws the same way once that
   * history falls outside the window.
   * A null cursor starts at the beginning of history. Throws {@link SyncCursorError} when the
   * cursor belongs to another scope or the required history falls outside the retained window.
   * The caller must resnapshot, including when a null cursor would start before the retained history.
   */
  pull(required: { grant: SyncGrant; cursor: string | null }): Promise<ChangePage<T>>;
  /** A full resnapshot with its cursor, for an expired or absent cursor. */
  snapshot(required: { grant: SyncGrant }): Promise<SnapshotPage<T>>;
}
