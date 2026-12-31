import type { AssistantReplyRedactionOptions } from '../assistant-reply-redaction.js';
import type { UserTextRedactionOptions } from '../../core/user-text-redaction.js';
/** Sqlite transcript adapter. The host owns the opened, migrated kernel and its lifetime. */
// Use this owner-bound store for shared databases: legacy/sqlite conversations filter by
// project_id with no owner predicate and assume a single-user local trust model.
import type { Clock } from '@jini-ai/core/primitives';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { Kysely } from 'kysely';
import type { ChatDatabase } from '../sql/tables.js';
import type { ChatOwnerScope, ChatStore, ChatHistoryMaintenance } from '../ports.js';
import { createSqlChatStore } from '../sql/store.js';
import { createSqlChatMaintenance } from '../sql/maintenance.js';
import { validateKernel } from '../sql/boundary.js';
export type { ChatDatabase, AiChatsTable, AiChatMessagesTable } from '../sql/tables.js';

/** Borrow an existing kernel, with no configuration, migration or connection lifecycle effects.
 * @example createSqliteChatStore({ kernel, scope, clock: { nowMs: () => 42 } })
 * @throws ChatStoreError invalid-input for a mismatched dialect/transport or owner scope.
 */
export function createSqliteChatStore<DB extends ChatDatabase>(
  required: { kernel: StorageKernel<Kysely<DB>, DB>; scope: ChatOwnerScope; clock: Clock },
  optional: UserTextRedactionOptions & AssistantReplyRedactionOptions = {},
): ChatStore {
  validateKernel({ kernel: required.kernel, transports: ['better-sqlite3'], dialect: 'sqlite' });
  return createSqlChatStore(required, optional);
}

/** Privileged bounded expiry maintenance; never hand this collaborator to request handlers. */
export function createSqliteChatMaintenance<DB extends ChatDatabase>(required: { kernel: StorageKernel<Kysely<DB>, DB> }): ChatHistoryMaintenance {
  validateKernel({ kernel: required.kernel, transports: ['better-sqlite3'], dialect: 'sqlite' });
  return createSqlChatMaintenance(required);
}

import { createRequire } from 'node:module';

// Compatibility factories are synchronous. Borrowed kernels need no database module.
function sqliteDriver(): typeof import('@jini-ai/db/kernel/sqlite') {
  return createRequire(import.meta.url)('@jini-ai/db/kernel/sqlite');
}
import type { SqliteConnectionSource, SqliteObservationOptions } from '@jini-ai/db/kernel/sqlite';
export { CHAT_HISTORY_DDL, ensureChatHistoryTables } from './schema.js';

/** Compatibility wrapper over db's memoized kernel; joins the exact raw-handle kernel context.
 * @example createChatHistoryStore({ db, scope, clock: { nowMs: () => 42 } })
 */
export function createChatHistoryStore(
  { db, scope, clock }: { db: SqliteConnectionSource; scope: ChatOwnerScope; clock: Clock },
  optional: UserTextRedactionOptions & AssistantReplyRedactionOptions & SqliteObservationOptions = {},
): ChatStore {
  return createSqliteChatStore({ kernel: sqliteDriver().sqliteKernel<ChatDatabase>({ source: db }, optional), scope, clock }, optional);
}

/** Compatibility retention wrapper; the caller still owns the handle and its configuration. */
export function createChatHistoryMaintenance(
  { db }: { db: SqliteConnectionSource }, optional: SqliteObservationOptions = {},
): ChatHistoryMaintenance {
  return createSqliteChatMaintenance({ kernel: sqliteDriver().sqliteKernel<ChatDatabase>({ source: db }, optional) });
}

export { createChatBulkDeletion } from '../sql/bulk-deletion.js';
