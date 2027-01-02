import { conversationRemovalEvents } from '../removal.js';
import type { MessagePreparationOptions } from '@jini-ai/core/chat-storage';
import type { Kysely } from 'kysely';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { Clock } from '@jini-ai/core/primitives';
import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import type { ConversationIdPort } from '../json.js';
import type {
  ConversationDatabase, Pad, SqliteConversationContext, SqliteConversationDatabase,
  SqliteConversationStore, TranscriptMessage,
} from './sqlite-types.js';
import { assertConversationSchema, listConversations, pruneGaps, writeGap } from './sqlite-queries.js';
import { createConversation, removeConversation, renameConversation, saveMessage } from './sqlite-writes.js';
import { importLegacySnapshot } from './sqlite-import.js';
import { decodeConversationJson, encodeConversationJson } from './sqlite-validation.js';

export { SQLITE_CONVERSATION_LEDGER_TABLE, SQLITE_CONVERSATION_MIGRATIONS } from './migrations/index.js';
export type { LegacyConversationImport, LegacyConversationImportResult, SqliteConversationDatabase, SqliteConversationStore } from './sqlite-types.js';

async function appendToolGap({ context, entry }: {
  context: SqliteConversationContext; entry: ToolGapEntry;
}, _optional: Pad = {}): Promise<void> {
  const json = encodeConversationJson({ value: entry, failureMessage: 'Conversation audit entry could not be encoded. Nothing was written.' });
  await context.transaction(() => context.run(async db => {
    await writeGap({ db, id: entry.id, json });
    await pruneGaps({ db });
  }));
}

/**
 * Borrow a migrated SQLite kernel for daemon transcripts and bounded tool-gap audits. The host
 * runs the exported TS migrations first and owns the kernel's entire lifetime. No driver is loaded.
 * Writes join host transactions; legacy import is an independent, once-per-source boot operation.
 */
export async function createSqliteConversationStore<
  Message extends TranscriptMessage, DB extends SqliteConversationDatabase = SqliteConversationDatabase,
>(
  { kernel, now, newId }: { kernel: StorageKernel<Kysely<DB>, DB>; now: Clock['nowMs']; newId: ConversationIdPort },
  preparation: MessagePreparationOptions = {},
): Promise<SqliteConversationStore<Message>> {
  if (kernel.dialect !== 'sqlite' || kernel.transport !== 'better-sqlite3') {
    throw new Error('Conversation storage requires a SQLite better-sqlite3 kernel.');
  }
  await kernel.ready;
  const context: SqliteConversationContext = {
    // Narrow only the table view; every query keeps the injected kernel's transaction executor.
    run: body => kernel.run(db => body(db as unknown as ConversationDatabase)),
    transaction: body => kernel.transaction(body), inTransaction: () => kernel.inTransaction(), now, newId, preparation,
  };
  await context.run(db => assertConversationSchema({ db }));
  return bindStore<Message>({ context });
}

function bindStore<Message extends TranscriptMessage>({ context }: {
  context: SqliteConversationContext;
}, _optional: Pad = {}): SqliteConversationStore<Message> {
  const events = conversationRemovalEvents();
  return {
    onRemoved: events.onRemoved,
    list: (_required, _optional = {}) => context.run(db => listConversations({ db })),
    create: (_required, _optional = {}) => createConversation({ context }),
    rename: (input, _optional = {}) => renameConversation({ context, ...input }),
    remove: async (input, _optional = {}) => {
      await removeConversation({ context, ...input });
      await events.removed(input);
    },
    loadMessages: ({ conversationId }, _optional = {}) => context.run(async db => {
      const rows = await db.selectFrom('jini_daemon_messages').select('json')
        .where('conversation_id', '=', conversationId).orderBy('position').execute();
      return rows.map(row => decodeConversationJson<Message>({ json: row.json, kind: 'message' }));
    }),
    saveMessage: (input, _optional = {}) => saveMessage({ context, ...input }),
    appendToolGap: (input, _optional = {}) => appendToolGap({ context, ...input }),
    listToolGaps: (_required, { limit = 100 } = {}) => context.run(async db => {
      const size = Number.isNaN(limit) ? 100 : Math.max(1, Math.min(200, Math.trunc(limit)));
      const rows = await db.selectFrom('jini_daemon_tool_gaps').select('json').orderBy('sequence', 'desc').limit(size).execute();
      return rows.map(row => decodeConversationJson<ToolGapEntry>({ json: row.json, kind: 'audit entry' }));
    }),
    importLegacySnapshot: (input, _optional = {}) => importLegacySnapshot({ context, input }),
  };
}
