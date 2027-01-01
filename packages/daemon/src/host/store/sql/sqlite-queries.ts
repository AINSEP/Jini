import type { Selectable } from 'kysely';
import type { ConversationSummary } from '../../conversation-store.js';
import type { ConversationDatabase, Pad, SqliteConversationDatabase } from './sqlite-types.js';
import { SQLITE_CONVERSATION_LEDGER_TABLE, SQLITE_CONVERSATION_MIGRATIONS } from './migrations/index.js';

/** Opening borrows an already-migrated database; it never performs schema setup or repairs history. */
export async function assertConversationSchema({ db }: { db: ConversationDatabase }, _optional: Pad = {}): Promise<void> {
  let history: { id: string; checksum: string }[];
  try {
    history = await db.selectFrom(SQLITE_CONVERSATION_LEDGER_TABLE).select(['id', 'checksum']).orderBy('id').execute();
  } catch (cause) { throw new Error('Conversation database is not migrated. Run the registered conversation migrations before opening it.', { cause }); }
  if (history.length !== SQLITE_CONVERSATION_MIGRATIONS.length || history.some((row, index) => {
    const step = SQLITE_CONVERSATION_MIGRATIONS[index];
    return row.id !== step?.id || row.checksum !== step?.checksum;
  })) throw new Error('Conversation migration history does not match this runtime.');
  try {
    await db.selectFrom('jini_daemon_conversations').select(['sequence', 'id', 'title', 'created_at', 'updated_at']).limit(0).execute();
    await db.selectFrom('jini_daemon_messages').select(['conversation_id', 'id', 'position', 'json']).limit(0).execute();
    await db.selectFrom('jini_daemon_tool_gaps').select(['sequence', 'id', 'json']).limit(0).execute();
    await db.selectFrom('jini_daemon_conversation_imports').select(['source_id', 'conversations', 'messages', 'tool_gaps']).limit(0).execute();
  } catch (cause) { throw new Error('Conversation database tables are missing or incomplete. Restore the migrated conversation database before opening it.', { cause }); }
}

export async function listConversations({ db }: { db: ConversationDatabase }, _optional: Pad = {}): Promise<ConversationSummary[]> {
  const rows = await db.selectFrom('jini_daemon_conversations as c').select(eb => [
    'c.id', 'c.title', 'c.created_at', 'c.updated_at',
    eb.selectFrom('jini_daemon_messages as m').select(eb.fn.countAll<number>().as('count'))
      .whereRef('m.conversation_id', '=', 'c.id').as('message_count'),
  ]).orderBy('c.updated_at', 'desc').orderBy('c.sequence').execute();
  return rows.map(row => ({ id: row.id, title: row.title, createdAt: row.created_at,
    updatedAt: row.updated_at, messageCount: Number(row.message_count) }));
}

export async function requireConversation(
  { db, id }: { db: ConversationDatabase; id: string }, _optional: Pad = {},
): Promise<Selectable<SqliteConversationDatabase['jini_daemon_conversations']>> {
  const row = await db.selectFrom('jini_daemon_conversations').selectAll().where('id', '=', id).executeTakeFirst();
  // The requested identifier is host-controlled and may contain private text. Do not echo it.
  if (row === undefined) throw new Error('Conversation does not exist.');
  return row;
}

/** Latest append wins, independent of the audit timestamp (a late explanation revises the same id). */
export async function writeGap({ db, id, json }: {
  db: ConversationDatabase; id: string; json: string;
}, _optional: Pad = {}): Promise<void> {
  await db.deleteFrom('jini_daemon_tool_gaps').where('id', '=', id).execute();
  await db.insertInto('jini_daemon_tool_gaps').values({ id, json }).execute();
}

export async function pruneGaps({ db }: { db: ConversationDatabase }, _optional: Pad = {}): Promise<void> {
  await db.deleteFrom('jini_daemon_tool_gaps').where('sequence', 'not in',
    db.selectFrom('jini_daemon_tool_gaps').select('sequence').orderBy('sequence', 'desc').limit(1000)).execute();
}
