import { prepareMessageForStorage } from '@jini-ai/core/chat-storage';
import { withPrivateCause } from '@jini-ai/core/redaction';
import type { JsonFileRead } from '@jini-ai/core/contracts/site/fs-durable-json';
import type {
  ConversationDatabase, LegacyConversation, LegacyConversationImport, LegacyConversationImportResult,
  LegacySnapshot, Pad, SqliteConversationContext,
} from './sqlite-types.js';
import { pruneGaps, writeGap } from './sqlite-queries.js';
import { encodeConversationJson, validateLegacySnapshot } from './sqlite-validation.js';

async function readSource({ input }: { input: LegacyConversationImport }, _optional: Pad = {}): Promise<JsonFileRead> {
  try { return await input.readSnapshot({}); }
  catch (cause) { throw withPrivateCause({ error: new Error('Legacy conversation data could not be read. Nothing was imported.'), cause }); }
}

async function insertConversation({ context, db, row }: {
  context: SqliteConversationContext; db: ConversationDatabase; row: LegacyConversation;
}, _optional: Pad = {}): Promise<void> {
  const existing = await db.selectFrom('jini_daemon_conversations').select('id').where('id', '=', row.id).executeTakeFirst();
  if (existing) throw new Error('Legacy conversation IDs overlap existing history. Nothing was imported.');
  await db.insertInto('jini_daemon_conversations').values({
    id: row.id, title: row.title, created_at: row.createdAt, updated_at: row.updatedAt,
  }).execute();
  for (const [position, incoming] of row.messages.entries()) {
    const { message } = prepareMessageForStorage({ message: incoming }, context.preparation);
    await db.insertInto('jini_daemon_messages').values({ conversation_id: row.id, id: message.id, position,
      json: encodeConversationJson({ value: message, failureMessage: 'Legacy conversation data is malformed. Nothing was imported.' }),
    }).execute();
  }
}

async function insertSnapshot({ context, db, snapshot, sourceId }: {
  context: SqliteConversationContext; db: ConversationDatabase; snapshot: LegacySnapshot; sourceId: string;
}, _optional: Pad = {}): Promise<LegacyConversationImportResult> {
  for (const row of snapshot.conversations) await insertConversation({ context, db, row });
  for (const entry of snapshot.toolGaps) await writeGap({ db, ...entry });
  await pruneGaps({ db });
  const counts = { conversations: snapshot.conversations.length,
    messages: snapshot.conversations.reduce((sum, row) => sum + row.messages.length, 0), tool_gaps: snapshot.toolGaps.length };
  // The durable receipt commits with the imported rows; deleting a chat must never delete this receipt.
  await db.insertInto('jini_daemon_conversation_imports').values({ source_id: sourceId, ...counts }).execute();
  return { status: 'imported', conversations: counts.conversations, messages: counts.messages, toolGaps: counts.tool_gaps };
}

/** Own one transaction so a caller catching a failure cannot commit a partially imported snapshot. */
export async function importLegacySnapshot({ context, input }: {
  context: SqliteConversationContext; input: LegacyConversationImport;
}, _optional: Pad = {}): Promise<LegacyConversationImportResult> {
  if (input.sourceId.length === 0) throw new Error('Legacy conversation import needs a stable source identifier.');
  if (context.inTransaction()) throw new Error('Legacy conversation import must run outside a host transaction.');
  return context.transaction<LegacyConversationImportResult>(() => context.run<LegacyConversationImportResult>(async db => {
    const receipt = await db.selectFrom('jini_daemon_conversation_imports').selectAll()
      .where('source_id', '=', input.sourceId).executeTakeFirst();
    if (receipt) return { status: 'already-imported', conversations: receipt.conversations,
      messages: receipt.messages, toolGaps: receipt.tool_gaps };
    const read = await readSource({ input });
    if (read.state === 'missing') return { status: 'missing' };
    if (read.state === 'unreadable') throw new Error('Legacy conversation data is unreadable. Nothing was imported.');
    return insertSnapshot({ context, db, snapshot: validateLegacySnapshot({ value: read.value }), sourceId: input.sourceId });
  }));
}
