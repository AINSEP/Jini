/** One SQL query body upstreamed from the existing host adapter; no resource/schema ownership. */
// Legacy project/conversation CRUD trusts access to a local database file; this owner-bound store
// serves shared databases instead. Choose by trust model: borrowing a handle must not grant access
// to every tenant, and this adapter neither chooses that handle's file nor owns its lifetime.
/**
 * Every read/write uses the authenticated (scope_id, owner_kind, owner_id) tuple; store construction
 * must not turn a shared database into access to other owners' conversations. Append reads and
 * assigns position in one transaction under the conversation lock: PostgreSQL READ COMMITTED alone
 * cannot serialize two appends as SQLite BEGIN IMMEDIATE does. The unique conversation/position
 * constraint remains the backstop, and nested appends join the host's existing transaction.
 */
import type { Kysely } from 'kysely';
import type { Clock } from '@jini-ai/core/primitives';
import { parseJsonOrUndef, type StorageKernel } from '@jini-ai/core/contracts/storage';
import { foldersFromReceipts } from '../../core/accepted-input.js';
import { redactUserMessage, type UserTextRedactionOptions } from '../../core/user-text-redaction.js';
import { redactReplyForStorage, type AssistantReplyRedactionOptions } from '../assistant-reply-redaction.js';
import type { ChatMessage } from '../../core/messages.js';
import { MID_RUN_USER_MESSAGE_EVENT_NAME } from '../../core/turn-usage.js';
import type { ChatStore, ChatOwnerScope } from '../ports.js';
import type { ChatDatabase } from './tables.js';
import { copyScope, atStoreBoundary, chatKernelTables } from './boundary.js';
import type { MessageRow } from './store-rows.js';
import {
  getConversation, historyList, historyRead, listConversations, listMessages, listRecentMessages, messageById, messageEventsWithValidity, pageMessageRows,
  messagesVersion, pageConversations, pageMessages, type SqlStoreContext,
} from './store-queries.js';
import { createConversation, deleteConversation, renameConversation, touchConversation, updateConversation, writeMessage } from './store-writes.js';

/** Project only existing ai_* fields: resumable and lastRunEventId belong to run state. */
// Both fields disappear on a transcript round trip today. Adding columns alone would let the
// browser persist claims about a run it does not own. First associate the run with its conversation
// and let the daemon persist authoritative stream/terminal state, then extend storage for it.
// The legacy messages store does retain last_run_event_id; that is a separate trust model, not
// evidence that this projection preserves it. A schema extension also needs host-owned follow-up
// migrations, because changing the DDL constant cannot update databases already migrated.
export function toMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id, role: row.role as ChatMessage['role'], content: row.content,
    ...agentFields(row),
    ...jsonFields(row),
    ...runFields(row),
    createdAt: Number(row.created_at),
    ...(row.started_at === null ? {} : { startedAt: Number(row.started_at) }),
    ...(row.ended_at === null ? {} : { endedAt: Number(row.ended_at) }),
  };
}

/** Empty agent columns are omitted, not projected as empty strings. */
function agentFields(row: MessageRow): Pick<ChatMessage, 'agentId' | 'agentName'> {
  return {
    ...(row.agent_id ? { agentId: row.agent_id } : {}),
    ...(row.agent_name ? { agentName: row.agent_name } : {}),
  };
}

/** Unparseable or absent JSON columns are omitted rather than failing the read. */
function jsonFields(row: MessageRow): Pick<ChatMessage, 'events' | 'attachments' | 'folders'> {
  const events = parseJsonOrUndef({ s: row.events_json });
  const attachments = parseJsonOrUndef({ s: row.attachments_json });
  const folders = foldersFromReceipts({ events });
  return {
    ...(events === undefined ? {} : { events }),
    ...(folders.length ? { folders } : {}),
    ...(attachments === undefined ? {} : { attachments }),
  };
}

/** Project metadata without retaining assistant event trees. User folder receipts still hydrate
 * through the existing mapper; unusual assistant receipts with folders need the same projection. */
function rawMessageMetadata({ row }: { row: MessageRow }, _optional = {}): ChatMessage {
  const hasFolderReceipt = row.events_json?.includes(`"name":"${MID_RUN_USER_MESSAGE_EVENT_NAME}"`) && row.events_json.includes('"folders"');
  const needsReceipts = row.role === 'user' || hasFolderReceipt;
  const message = toMessage({ ...row, events_json: needsReceipts ? row.events_json : null });
  delete message.events;
  return message;
}

/** Empty run columns are omitted. */
function runFields(row: MessageRow): Pick<ChatMessage, 'runId' | 'runStatus'> {
  return {
    ...(row.run_id ? { runId: row.run_id } : {}),
    ...(row.run_status ? { runStatus: row.run_status as NonNullable<ChatMessage['runStatus']> } : {}),
  };
}

type RawMessageRow = MessageRow & { events_json_valid: number | null };

/** Keep malformed-column tolerance without reserializing event trees. SQLite validates in SQL;
 * PostgreSQL 14 lacks a safe built-in JSON try-cast, so validate and discard one row's parsed value.
 * @complexity O(row JSON size) time; PG14 temporarily allocates one event tree, SQLite none. */
export function validatedEventsJson({ row }: { row: Pick<RawMessageRow, "events_json" | "events_json_valid"> }, _optional = {}): string | undefined {
  if (!row.events_json) return undefined;
  if (row.events_json_valid !== null) return Number(row.events_json_valid) === 1 ? row.events_json : undefined;
  try { JSON.parse(row.events_json); return row.events_json; }
  catch { return undefined; }
}

type OrderMessages = (messages: ChatMessage[]) => ChatMessage[];
const METADATA_PAGE = 200;

/** The metadata half of a history response, read eagerly so ownership and query errors still
 * surface at the store boundary. It walks `pageMessageRows` without assistant payloads: only rows
 * that can carry folder receipts (user rows, or a rare assistant row with a mid-run user message)
 * bring their events_json, which the projection parses for folders and then drops.
 * @complexity O(n) metadata for n messages; payloads only for receipt-bearing rows. */
async function messageMetadata({ ctx, conversationId }: { ctx: SqlStoreContext; conversationId: string }, orderMessages: OrderMessages) {
  const rows: MessageRow[] = [];
  for (let cursor: string | undefined; ;) {
    const page = await pageMessageRows({ ctx, conversationId, options: { limit: METADATA_PAGE, ...(cursor ? { cursor } : {}) } }, { includeEvents: 'receipts' });
    rows.push(...page.rows);
    if (!page.nextCursor) return orderMessages(rows.map(row => rawMessageMetadata({ row })));
    cursor = page.nextCursor;
  }
}

/** Emit metadata and opaque event JSON separately, so neither an aggregate response string nor
 * all parsed assistant events coexist. The borrowed query still holds O(total stored JSON) strings.
 * That was true before paging; now each message's events_json is read only when its turn comes, so
 * all raw event strings do not coexist either: the retained payload is the one row being yielded. The reads are
 * not one snapshot; a row deleted between the passes is emitted without events, as a missing row would.
 * @complexity O(total JSON bytes) time; O(largest row) retained raw strings; PG validation peaks at one event tree. */
async function* messageJsonChunks(
  { ctx, conversationId, messages }: { ctx: SqlStoreContext; conversationId: string; messages: ChatMessage[] },
  _optional = {},
): AsyncIterable<string> {
  yield '{"messages":[';
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    const row = await atStoreBoundary({ operation: () => messageEventsWithValidity({ ctx, conversationId, messageId: message.id }) });
    const eventsJson = row && validatedEventsJson({ row });
    if (index > 0) yield ',';
    const metadataJson = JSON.stringify(message);
    if (eventsJson === undefined) { yield metadataJson; continue; }
    yield metadataJson.slice(0, -1) + ',"events":';
    yield eventsJson;
    yield '}';
  }
  yield ']}';
}

/**
 * Returns a {@link ChatHistoryStore} that can only ever see `scope`'s own conversations.
 *
 * @param kernel the borrowed kernel. Nothing here opens, closes or configures a database; SQLite's
 *   `ON DELETE CASCADE` needs `foreign_keys = ON`, which the host must enable.
 * @param scope the isolation predicate, resolved from the host's authentication. For a guest,
 *   `ownerId` must already be a hash of the session key (`tenant-scope.ts`).
 * @param clock the host's core Clock; tests pass a fake for deterministic time.
 * @complexity each method is one to four indexed statements; conversation summaries scan their
 *   messages and embedded events in SQL; `messages` is O(messages in the conversation).
 */
export function createSqlChatStore<DB extends ChatDatabase>(
  { kernel, scope: inputScope, clock }: { kernel: StorageKernel<Kysely<DB>, DB>; scope: ChatOwnerScope; clock: Clock },
  redactionOptions: UserTextRedactionOptions & AssistantReplyRedactionOptions = {},
): Required<Omit<ChatStore, 'search'>> {
  // The single subset boundary: DB must contain both required table definitions. Extra host tables
  // stay on the exact borrowed kernel; its transaction context is never projected or recreated.
  const ctx: SqlStoreContext = {
    kernel: chatKernelTables<DB>({ kernel }, {}),
    scope: copyScope({ scope: inputScope }),
    clock,
    toMessage,
  };
  return {
    history: {
      list: (_required, options = {}) => atStoreBoundary({ operation: () => historyList({ ctx, options }) }),
      read: (required, options = {}) => atStoreBoundary({ operation: () => historyRead({ ctx, chatId: required.chatId, options }) }),
    },
    list: () => atStoreBoundary({ operation: () => listConversations({ ctx }) }),
    get: (required, _optional = {}) => atStoreBoundary({ operation: () => getConversation({ ctx, id: required.id }) }),
    create: (input, _optional = {}) => atStoreBoundary({ operation: () => createConversation({ ctx, input }) }),
    rename: (required, optional = {}) => atStoreBoundary({ operation: () => {
      const { source = "manual" } = optional;
      return renameConversation({ ctx, id: required.id, title: required.title, source });
    } }),
    setPinned: ({ id, pinned }, _optional = {}) => atStoreBoundary({ operation: () => updateConversation({ ctx, id, pinned, source: "manual" }) }),
    updateConversation: (required, optional = {}) => atStoreBoundary({ operation: () => {
      const { id, title, pinned } = required, { source = "manual" } = optional;
      return updateConversation({ ctx, id, ...(title === undefined ? {} : { title }), ...(pinned === undefined ? {} : { pinned }), source });
    } }),
    touch: (required, options = {}) => atStoreBoundary({ operation: () => touchConversation({ ctx, id: required.id, options }) }),
    delete: (required, _optional = {}) => atStoreBoundary({ operation: () => deleteConversation({ ctx, id: required.id }) }),
    messages: (required, optional = {}) => atStoreBoundary({ operation: () => {
      const { includeEvents = true } = optional;
      return listMessages({ ctx, conversationId: required.conversationId }, { includeEvents });
    } }),
    recentMessages: (_required, options = {}) => atStoreBoundary({ operation: () => listRecentMessages({ ctx }, options) }),
    message: (required, _optional = {}) => atStoreBoundary({ operation: () => messageById({ ctx, conversationId: required.conversationId, messageId: required.messageId }) }),
    messagesVersion: (required, _optional = {}) => atStoreBoundary({ operation: () => messagesVersion({ ctx, conversationId: required.conversationId }) }),
    messagesJson: (required, optional = {}) => atStoreBoundary({ operation: async () => {
      const { conversationId } = required, { orderMessages = messages => messages } = optional;
      const messages = await messageMetadata({ ctx, conversationId }, orderMessages);
      return messageJsonChunks({ ctx, conversationId, messages });
    } }),
    appendMessage: (required, _optional = {}) => atStoreBoundary({ operation: () => appendRedacted({ ctx, redactionOptions, conversationId: required.conversationId, message: required.message }) }),
    pageConversations: (_required, options = {}) => atStoreBoundary({ operation: () => pageConversations({ ctx, options }) }),
    pageMessages: (input, options = {}) => atStoreBoundary({ operation: () => pageMessages({ ctx, input, options }) }),
  };
}

/** Redact the user text first, write once, then report (never log) that a secret was removed. */
async function appendRedacted(
  { ctx, redactionOptions, conversationId, message }: { ctx: SqlStoreContext; redactionOptions: UserTextRedactionOptions & AssistantReplyRedactionOptions; conversationId: string; message: ChatMessage },
): Promise<ChatMessage | null> {
  const prepared = redactUserMessage({ message }, { ...(redactionOptions.redactUserText ? { redactUserText: redactionOptions.redactUserText } : {}) });
  const saved = await writeMessage({ ctx, conversationId, message: assistantMessageForWrite(prepared.message, redactionOptions) });
  if (!saved || !prepared.secretRedacted) return saved;
  const signal = { secretRedacted: true as const, count: prepared.count };
  redactionOptions.onSecretRedacted?.(signal);
  return { ...saved, secretRedaction: signal };
}

function assistantMessageForWrite(message: ChatMessage, options: AssistantReplyRedactionOptions): ChatMessage {
  if (message.role !== 'assistant' || !options.redactAssistantReply) return message;
  const { content, events } = redactReplyForStorage({ content: message.content, events: message.events ?? [] }, options);
  return { ...message, content, ...(message.events === undefined ? {} : { events: [...events] }) };
}
