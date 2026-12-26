/**
 * @file Public Sync contracts shared by the replication core, the host ports and the fixture.
 *
 * Nothing here names SQLite, IndexedDB, Kysely or `@jini-ai/db/kernel`. The core owns the
 * replication protocol only; every durable concern is a host adapter behind a port.
 *
 * A record value is generic `T`. The fixture fingerprints payloads with a canonical JSON
 * encoding, so `T` must be JSON-compatible there (no functions, symbols, `undefined`, bigint or
 * non-finite numbers). A host digest may accept a wider `T` on the server.
 */

/**
 * The full partition of every synced record: app, environment, actor (the signed-in user) and
 * target (the resource or tenant the actor acts on).
 *
 * The four fields are kept separate and never concatenated into one string, so `actor 1 / target
 * 2` can never collide with `actor 2 / target 1`.
 */
export interface SyncScope {
  readonly appId: string;
  readonly environment: string;
  readonly actorId: string;
  readonly targetId: string;
}

/**
 * An authorization to sync one scope, valid for one epoch.
 *
 * An epoch is fresh and non-reusable: a sign-in, re-grant or same-account re-login always issues
 * a strictly higher epoch for the scope, never reusing an earlier one. An in-flight result is
 * applied only while its captured epoch is still the current one, so a result from a signed-out
 * session can never write after a re-login.
 */
export interface SyncGrant {
  readonly scope: SyncScope;
  readonly epoch: number;
}

/** A materialized record. A tombstone keeps `deleted: true` and its last revision. */
export interface SyncRecord<T> {
  readonly id: string;
  readonly value: T;
  readonly revision: number;
  readonly deleted: boolean;
}

/** One local edit. `baseRevision` is the server revision the edit was made against; `null` creates. */
export interface LocalWrite<T> {
  readonly id: string;
  readonly value: T;
  readonly baseRevision?: number | null;
}

/** Where a queued local edit stands. An applied edit leaves the queue entirely. */
export type LocalWriteStatus = 'pending' | 'conflict' | 'failed';

/** The answer to one local write. `record` is the optimistic local head after the edit. */
export interface SyncWriteResult<T> {
  readonly mutationId: string;
  readonly status: LocalWriteStatus;
  readonly record: SyncRecord<T>;
}

/** The wire payload of one mutation. Frozen once dispatched; a later edit is a new mutation. */
export interface SyncMutation<T> {
  readonly mutationId: string;
  readonly scope: SyncScope;
  readonly grantEpoch: number;
  readonly id: string;
  readonly value: T;
  readonly baseRevision: number;
  /** Canonical fingerprint of the payload, used to tell a replay from a conflicting reuse. */
  readonly fingerprint: string;
}

/** One entry of the local mutation queue: the wire payload plus local dispatch state. */
export interface QueuedMutation<T> extends SyncMutation<T> {
  readonly dispatched: boolean;
  readonly status: LocalWriteStatus;
  readonly message: string | null;
}

/** One ordered server change. A tombstone carries `deleted: true` and `value: null`. */
export interface SyncChange<T> {
  readonly sequence: number;
  readonly id: string;
  readonly revision: number;
  readonly value: T | null;
  readonly deleted: boolean;
}

/** One page of the ordered change feed plus the cursor to resume it. */
export interface ChangePage<T> {
  readonly changes: readonly SyncChange<T>[];
  readonly cursor: string | null;
  readonly hasMore: boolean;
}

/** A full resnapshot returned when a cursor has expired. */
export interface SnapshotPage<T> {
  readonly records: readonly SyncRecord<T>[];
  readonly cursor: string | null;
}

/** Per-mutation server outcome. `duplicate` is an exact replay of an already committed id. */
export type PushMutationStatus = 'applied' | 'duplicate' | 'conflict' | 'rejected';

/** One mutation's server answer. `change` is the ordered change it produced or replayed. */
export interface PushMutationResult<T> {
  readonly mutationId: string;
  readonly status: PushMutationStatus;
  readonly record: SyncRecord<T> | null;
  readonly change: SyncChange<T> | null;
  readonly message: string | null;
}

/** The server's answer to a push batch. `cursor` is the high-water after the batch. */
export interface ServerPushResult<T> {
  readonly results: readonly PushMutationResult<T>[];
  readonly cursor: string | null;
}

/**
 * The client's answer to a push. The cursor is the saved pull checkpoint.
 * `discarded` means the result was for a no-longer-current grant.
 */
export interface PushResult<T> extends ServerPushResult<T> {
  readonly discarded: boolean;
}

/** The client's answer to a pull. `discarded` means nothing was applied or advanced. */
export interface PullResult<T> extends ChangePage<T> {
  readonly discarded: boolean;
  readonly resnapshot: boolean;
}

/** What one `syncNow` did. */
export interface SyncCycleResult<T> {
  readonly push: PushResult<T>;
  readonly pull: PullResult<T>;
}

/** A read-only view of the client's sync state for one scope. */
export interface SyncStatus {
  readonly scope: SyncScope;
  readonly grantEpoch: number | null;
  readonly pending: number;
  readonly cursor: string | null;
  readonly lastError: string | null;
}
