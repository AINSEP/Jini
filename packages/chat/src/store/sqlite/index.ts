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
import { copyScope, validateKernel } from '../sql/boundary.js';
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

// Compatibility factories are synchronous. Borrowed kernels need no database module.
// Resolve through the same ESM loader as the host so one raw connection has one kernel.
const loadDriver = () => import('@jini-ai/db/kernel/sqlite');
type KernelArgs = Parameters<Awaited<ReturnType<typeof loadDriver>>['sqliteKernel']>;
type SqliteConnectionSource = KernelArgs[0]['source'];
type SqliteObservationOptions = NonNullable<KernelArgs[1]>;

function openKernel(db: SqliteConnectionSource, options: SqliteObservationOptions) {
  const source = '$client' in db ? db.$client : db;
  return loadDriver().then(({ sqliteKernel }) =>
    sqliteKernel<ChatDatabase>({ source }, options));
}

export { CHAT_HISTORY_DDL, ensureChatHistoryTables } from './schema.js';

/** Compatibility wrapper over db's memoized kernel; joins the exact raw-handle kernel context.
 * @example createChatHistoryStore({ db, scope, clock: { nowMs: () => 42 } })
 */
export function createChatHistoryStore(
  { db, scope, clock }: { db: SqliteConnectionSource; scope: ChatOwnerScope; clock: Clock },
  optional: UserTextRedactionOptions & AssistantReplyRedactionOptions & SqliteObservationOptions = {},
): ChatStore {
  const owner = copyScope({ scope });
  const open = () => openKernel(db, optional).then(kernel => createSqlChatStore({ kernel, scope: owner, clock }, optional));
  let pending: ReturnType<typeof open> | undefined;
  const store = () => pending ??= open();
  return {
    history: {
      list: async (...args) => (await store()).history.list(...args),
      read: async (...args) => (await store()).history.read(...args),
    },
    list: async () => (await store()).list(),
    get: async (...args) => (await store()).get(...args),
    create: async (...args) => (await store()).create(...args),
    rename: async (...args) => (await store()).rename(...args),
    setPinned: async (...args) => (await store()).setPinned(...args),
    updateConversation: async (...args) => (await store()).updateConversation(...args),
    touch: async (...args) => (await store()).touch(...args),
    delete: async (...args) => (await store()).delete(...args),
    messages: async (...args) => (await store()).messages(...args),
    message: async (...args) => (await store()).message(...args),
    messagesVersion: async (...args) => (await store()).messagesVersion(...args),
    messagesJson: async (...args) => (await store()).messagesJson(...args),
    appendMessage: async (...args) => (await store()).appendMessage(...args),
    recentMessages: async (...args) => (await store()).recentMessages(...args),
    pageConversations: async (...args) => (await store()).pageConversations(...args),
    pageMessages: async (...args) => (await store()).pageMessages(...args),
  };
}

/** Compatibility retention wrapper; the caller still owns the handle and its configuration. */
export function createChatHistoryMaintenance(
  { db }: { db: SqliteConnectionSource }, optional: SqliteObservationOptions = {},
): ChatHistoryMaintenance {
  let pending: Promise<ChatHistoryMaintenance> | undefined;
  return {
    async sweepExpired(...args) {
      pending ??= openKernel(db, optional).then(kernel => createSqliteChatMaintenance({ kernel }));
      return (await pending).sweepExpired(...args);
    },
  };
}

export { createChatBulkDeletion } from '../sql/bulk-deletion.js';

/** Borrow a connection for createTurnDedupe's persistence option. One writer owns
 * a namespace. Updates retain insertion order across restarts and TTL changes. */
export function createSqliteTurnPersistence({ db, namespace }: {
  db: import('better-sqlite3').Database; namespace: string;
}, _options = {}) {
  const committed = () => {
    if (db.inTransaction) throw new Error('Turn admission needs an independent commit.');
  };
  committed();
  db.exec(`CREATE TABLE IF NOT EXISTS jini_turn_admissions (
    position INTEGER PRIMARY KEY, namespace TEXT NOT NULL, attempt TEXT NOT NULL,
    entry TEXT NOT NULL, UNIQUE(namespace, attempt))`);
  const load = db.prepare<[string], { attempt: string; entry: string }>(
    'SELECT attempt, entry FROM jini_turn_admissions WHERE namespace = ? ORDER BY position');
  const put = db.prepare(`INSERT INTO jini_turn_admissions (namespace, attempt, entry) VALUES (?, ?, ?)
    ON CONFLICT(namespace, attempt) DO UPDATE SET entry = excluded.entry`);
  const remove = db.prepare('DELETE FROM jini_turn_admissions WHERE namespace = ? AND attempt = ?');
  return {
    load() {
      committed();
      return load.all(namespace).map(row => [row.attempt, row.entry] as const);
    },
    put(key: string, value: string) {
      committed();
      put.run(namespace, key, value);
    },
    remove(key: string) {
      committed();
      remove.run(namespace, key);
    },
  };
}
