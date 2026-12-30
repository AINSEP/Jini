import type { AssistantReplyRedactionOptions } from '../assistant-reply-redaction.js';
import type { UserTextRedactionOptions } from '../../core/user-text-redaction.js';
/** Pglite transcript adapter. The host owns the opened, migrated kernel and its lifetime. */
import type { Clock } from '@jini-ai/core/primitives';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { ChatDatabase } from '../sql/tables.js';
import type { ChatOwnerScope, ChatStore, ChatHistoryMaintenance } from '../ports.js';
import { createSqlChatStore } from '../sql/store.js';
import { createSqlChatMaintenance } from '../sql/maintenance.js';
import { validateKernel } from '../sql/boundary.js';
import type { Kysely } from 'kysely';

/** Borrow an existing kernel, with no configuration, migration or connection lifecycle effects.
 * @example createPgliteChatStore({ kernel, scope, clock: { nowMs: () => 42 } })
 * @throws ChatStoreError invalid-input for a mismatched dialect/transport or owner scope.
 */
export function createPgliteChatStore<DB extends ChatDatabase>(
  required: { kernel: StorageKernel<Kysely<DB>, DB>; scope: ChatOwnerScope; clock: Clock },
  optional: UserTextRedactionOptions & AssistantReplyRedactionOptions = {},
): ChatStore {
  validateKernel({ kernel: required.kernel, transports: ['pglite', 'pglite-socket'], dialect: 'postgres' });
  return createSqlChatStore(required, optional);
}

/** Privileged bounded expiry maintenance; never hand this collaborator to request handlers. */
export function createPgliteChatMaintenance<DB extends ChatDatabase>(required: { kernel: StorageKernel<Kysely<DB>, DB> }): ChatHistoryMaintenance {
  validateKernel({ kernel: required.kernel, transports: ['pglite', 'pglite-socket'], dialect: 'postgres' });
  return createSqlChatMaintenance(required);
}

export { createChatBulkDeletion } from '../sql/bulk-deletion.js';
export { CHAT_MESSAGES_VERSION_STATEMENTS } from '../sql/messages-version-ddl.js';
