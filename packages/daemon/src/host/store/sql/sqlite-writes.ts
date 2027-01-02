import { prepareMessageForStorage, reportPreparedMessage } from '@jini-ai/core/chat-storage';
import type { ConversationSummary } from '../../conversation-store.js';
import type { ConversationDatabase, Pad, SqliteConversationContext, TranscriptMessage } from './sqlite-types.js';
import { requireConversation } from './sqlite-queries.js';
import { encodeConversationJson } from './sqlite-validation.js';

export async function createConversation({ context }: {
  context: SqliteConversationContext;
}, _optional: Pad = {}): Promise<ConversationSummary> {
  return context.transaction(() => context.run(async db => {
    const id = context.newId({});
    const at = context.now();
    await db.insertInto('jini_daemon_conversations').values({ id, title: null, created_at: at, updated_at: at }).execute();
    return { id, title: null, createdAt: at, updatedAt: at, messageCount: 0 };
  }));
}

export async function renameConversation({ context, id, title }: {
  context: SqliteConversationContext; id: string; title: string;
}, _optional: Pad = {}): Promise<void> {
  await context.transaction(() => context.run(async db => {
    await requireConversation({ db, id });
    await db.updateTable('jini_daemon_conversations').set({ title, updated_at: context.now() }).where('id', '=', id).execute();
  }));
}

export async function removeConversation({ context, id }: {
  context: SqliteConversationContext; id: string;
}, _optional: Pad = {}): Promise<void> {
  await context.transaction(() => context.run(async db => {
    // Explicit child deletion also works when a host has not enabled SQLite's foreign_keys pragma.
    await db.deleteFrom('jini_daemon_messages').where('conversation_id', '=', id).execute();
    await db.deleteFrom('jini_daemon_conversations').where('id', '=', id).execute();
  }));
}

function titleFrom({ message }: { message: TranscriptMessage }, _optional: Pad = {}): string | null {
  if (message.role !== 'user') return null;
  const title = message.content.trim().split('\n', 1).join('').slice(0, 60);
  return title === '' ? null : title;
}

async function writeMessage({ db, conversationId, message, json }: {
  db: ConversationDatabase; conversationId: string; message: TranscriptMessage; json: string;
}, _optional: Pad = {}): Promise<void> {
  const previous = await db.selectFrom('jini_daemon_messages').select('position')
    .where('conversation_id', '=', conversationId).where('id', '=', message.id).executeTakeFirst();
  const tail = await db.selectFrom('jini_daemon_messages').select(db.fn.max<number>('position').as('last'))
    .where('conversation_id', '=', conversationId).executeTakeFirstOrThrow();
  await db.insertInto('jini_daemon_messages').values({
    conversation_id: conversationId, id: message.id, position: previous?.position ?? (tail.last ?? -1) + 1, json,
  }).onConflict(oc => oc.columns(['conversation_id', 'id']).doUpdateSet({ json })).execute();
}

export async function saveMessage({ context, conversationId, message: incoming }: {
  context: SqliteConversationContext; conversationId: string; message: TranscriptMessage;
}, _optional: Pad = {}): Promise<void> {
  const { message, signal } = prepareMessageForStorage({ message: incoming }, context.preparation);
  const json = encodeConversationJson({ value: message, failureMessage: 'Conversation message could not be encoded. Nothing was written.' });
  await context.transaction(() => context.run(async db => {
    const row = await requireConversation({ db, id: conversationId });
    await writeMessage({ db, conversationId, message, json });
    await db.updateTable('jini_daemon_conversations').set({
      title: row.title ?? titleFrom({ message }), updated_at: context.now(),
    }).where('id', '=', conversationId).execute();
  }));
  if (signal) reportPreparedMessage({ signal }, context.preparation);
}
