/**
 * @file Universal Sync contract and scoped replication client.
 *
 * This entry has no React, React Native, Expo, Node built-in, SQLite, IndexedDB, Kysely or
 * `@jini-ai/db/kernel` import. Durable adapters and schema ownership stay in the host.
 */
export type {
  ChangePage, LocalWrite, LocalWriteStatus, PullResult, PushMutationResult, PushMutationStatus,
  PushResult, QueuedMutation, ServerPushResult, SnapshotPage, SyncChange, SyncCycleResult,
  SyncGrant, SyncMutation, SyncRecord, SyncScope, SyncStatus, SyncWriteResult,
} from './contracts.js';
export {
  SYNC_COMMIT_FAILED, SYNC_CURSOR_INVALID, SYNC_INPUT_INVALID, SYNC_MUTATION_CONFLICT,
  SYNC_REVISION_CONFLICT, SYNC_SCOPE_DENIED,
  SyncCommitError, SyncCursorError, SyncError, SyncInputError, SyncMutationConflictError,
  SyncRevisionConflictError, SyncScopeDeniedError,
} from './errors.js';
export { normalizeSyncGrant, normalizeSyncScope, sameSyncScope, syncScopeKey } from './scope.js';
export { canonicalJson, snapshotRecord, syncMutationFingerprint } from './fingerprint.js';
export type {
  LocalWriteCommit, StoredCursor, SyncGrantAuthorization, SyncLocalHost, SyncServerHost,
} from './ports.js';
export { isCurrentGrant } from './ports.js';
export { createDataSync } from './client.js';
export type { DataSync, DataSyncDependencies } from './client.js';
