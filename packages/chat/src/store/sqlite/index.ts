import type { AssistantReplyRedactionOptions } from '../assistant-reply-redaction.js';
import type { UserTextRedactionOptions } from '../../core/user-text-redaction.js';
import type { Clock } from '@jini-ai/core/primitives';
import type { ChatDatabase } from '../sql/tables.js';
import type { ChatOwnerScope, ChatStore, ChatHistoryMaintenance } from '../ports.js';
import { createSqliteChatMaintenance, createSqliteChatStore } from './borrowed-kernel.js';
export { createSqliteChatMaintenance, createSqliteChatStore };
export type { ChatDatabase, AiChatsTable, AiChatMessagesTable } from '../sql/tables.js';

import { chatSqlPeer } from '../sql/peer.js';
const { sqliteKernel } = await chatSqlPeer('@jini-ai/db', () => import('@jini-ai/db/kernel/sqlite'));
import type { SqliteConnectionSource, SqliteObservationOptions } from '@jini-ai/db/kernel/sqlite';
export { CHAT_HISTORY_DDL, ensureChatHistoryTables } from './schema.js';

/** Compatibility wrapper over db's memoized kernel; joins the exact raw-handle kernel context.
 * @example createChatHistoryStore({ db, scope, clock: { nowMs: () => 42 } })
 */
export function createChatHistoryStore(
  { db, scope, clock }: { db: SqliteConnectionSource; scope: ChatOwnerScope; clock: Clock },
  optional: UserTextRedactionOptions & AssistantReplyRedactionOptions & SqliteObservationOptions = {},
): ChatStore {
  return createSqliteChatStore({ kernel: sqliteKernel<ChatDatabase>({ source: db }, optional), scope, clock }, optional);
}

/** Compatibility retention wrapper; the caller still owns the handle and its configuration. */
export function createChatHistoryMaintenance(
  { db }: { db: SqliteConnectionSource }, optional: SqliteObservationOptions = {},
): ChatHistoryMaintenance {
  return createSqliteChatMaintenance({ kernel: sqliteKernel<ChatDatabase>({ source: db }, optional) });
}

export { createChatBulkDeletion } from '../sql/bulk-deletion.js';
