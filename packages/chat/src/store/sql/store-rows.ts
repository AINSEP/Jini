/**
 * Pure row shapes, encoders and decoders for the owner-bound SQL chat store. Nothing here touches
 * a kernel, a transaction or a clock: the transactional writers in `store-writes.ts` and the query
 * builders in `store-queries.ts` import these, so encoding can change without moving a write
 * across a transaction boundary.
 */
import { sql } from 'kysely';
import { parseJsonOrUndef } from '@jini-ai/core/contracts/storage';
import type { OnConflictBuilder, RawBuilder } from 'kysely';
import type { ChatMessage } from '../../core/messages.js';
import { MID_RUN_USER_MESSAGE_EVENT_NAME } from '../../core/turn-usage.js';
import type { ChatConversation, ChatTitleSource } from '../ports.js';
import { ChatStoreError } from '../errors.js';
import { persistedEvents } from '../../core/persisted-events.js';
import type { ChatDatabase } from './tables.js';

export const MESSAGE_POSITION = 'm.position';

export const CONVERSATION_UPDATED_AT = 'c.updated_at';

/** UTF-8 byte ordinal ordering, identical on SQLite BINARY and PostgreSQL C collation. */
export function ordinalId({ dialect, column }: { dialect: 'sqlite' | 'postgres'; column: 'c.id' | 'm.id' }, _optional: Record<string, never> = {}) {
  return dialect === 'sqlite' ? sql<string>`${sql.ref(column)} collate BINARY` : sql<string>`${sql.ref(column)} collate "C"`;
}

/** The lock every position-assigning append to one conversation takes. */
export function conversationLockKey({ conversationId }: { conversationId: string }, _optional: Record<string, never> = {}): string {
  return `chat-conversation:${conversationId}`;
}

/** Acceptance, pinning and bulk deletion must acquire the same conversation-slot fence. */
export function chatSlotLockKey({ conversationId }: { conversationId: string }): string {
  return `chat-slot:${conversationId}`;
}

export interface ConversationRow {
  id: string;
  title: string | null;
  title_source: string;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
  pinned_at?: number | null;
  message_count: number | string | bigint | null;
}

export interface MessageRow {
  id: string;
  role: string;
  content: string;
  agent_id: string | null;
  agent_name: string | null;
  events_json: string | null;
  attachments_json: string | null;
  run_id: string | null;
  run_status: string | null;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  /** The row's change marker, selected only by metadata reads (`includeEvents: false`). */
  version?: string | null;
}

export function toConversation(row: ConversationRow): ChatConversation {
  return {
    id: row.id,
    title: row.title,
    titleSource: row.title_source as ChatTitleSource,
    ...(row.pinned_at == null ? {} : { pinned: true }),
    // COUNT(*) never yields null; Number() also maps a driver's string/bigint count.
    messageCount: Number(row.message_count),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    ...(row.expires_at === null ? {} : { expiresAt: Number(row.expires_at) }),
  };
}

/** Serialize an optional JSON column: an absent or empty value is stored as SQL NULL. */
function encodeJsonColumn(value: unknown): string | null {
  return value ? JSON.stringify(value) : null;
}

/**
 * The `ai_chat_messages` insert values for one message at a fixed position. `now` is only called
 * when the message carries no `createdAt`, so a counting clock sees exactly the reads it always did.
 */
export function encodeMessageRow(
  { message: m, conversationId, position, now }: { message: ChatMessage; conversationId: string; position: number; now: () => number },
  _optional = {},
) {
  const at = m.createdAt ?? now();
  return {
    id: m.id,
    conversation_id: conversationId,
    role: m.role,
    content: m.content,
    agent_id: m.agentId ?? null,
    agent_name: m.agentName ?? null,
    events_json: encodeJsonColumn(m.events && persistedEvents(m.events)),
    attachments_json: encodeJsonColumn(m.attachments),
    run_id: m.runId ?? null,
    run_status: m.runStatus ?? null,
    position,
    created_at: at,
    started_at: m.startedAt ?? null,
    ended_at: m.endedAt ?? null,
    updated_at: at,
  };
}

/** The row's next change stamp: `at`, but strictly past its previous stamp, so two writes in one
 * clock tick (or a clock that steps back) still produce two versions. `previous` is the row column
 * in a plain UPDATE, or the original row in an upsert's conflict clause. */
export function nextUpdatedAt(
  { dialect, at, previous = sql<number>`updated_at` }: { dialect: 'sqlite' | 'postgres'; at: number | RawBuilder<number>; previous?: RawBuilder<number> },
  _optional: Record<string, never> = {},
): RawBuilder<number> {
  const next = sql<number>`coalesce(${previous}, 0) + 1`;
  return dialect === 'sqlite' ? sql<number>`max(${next}, ${at})` : sql<number>`greatest(${next}, ${at})`;
}

/** A metadata read's per-message change marker; full reads leave it null (the message itself is
 * the latest value). `updated_at` is an integer column, so the text cast is the same on both
 * dialects and the marker is an opaque string to a client. */
export function messageVersionColumn({ includeVersion }: { includeVersion: boolean }, _optional = {}) {
  return includeVersion ? sql<string | null>`cast(m.updated_at as text)` : sql<string | null>`null`;
}

/** Which rows' events_json a message read selects; the others read as null. */
export type MessageEventsMode = boolean | 'user' | 'receipts';
const MID_RUN_RECEIPT_NEEDLE = `"name":"${MID_RUN_USER_MESSAGE_EVENT_NAME}"`;

/** Receipt-bearing user rows retain their public metadata while large assistant histories stay
 * outside recovery/acceptance projections. Both dialects evaluate the same CASE expression. */
export function messageEventsColumn({ includeEvents }: { includeEvents: MessageEventsMode }, _options = {}) {
  if (includeEvents === 'user') return sql<string | null>`case when m.role = 'user' then m.events_json else null end`;
  // A history metadata pass needs folder receipts, which a user row or (rarely) an assistant row
  // with a mid-run user message carries. LIKE is a portable, deliberately loose prefilter (`_` is a
  // wildcard): the JS projection re-checks the exact text. The scan stays inside the database, so a
  // screenshot-heavy assistant row is never copied into the JS heap just to learn it has no receipt.
  if (includeEvents === 'receipts') return sql<string | null>`case when m.role = 'user'
    or (m.events_json like ${'%' + MID_RUN_RECEIPT_NEEDLE + '%'} and m.events_json like '%"folders"%')
    then m.events_json else null end`;
  return includeEvents ? sql<string | null>`m.events_json` : sql<string | null>`null`;
}

/** The bounded history reader's projection: no attachment, agent or run column is selected. */
interface HistoryRow {
  id: string;
  role: string;
  content: string;
  position: number;
  created_at: number;
  events_json: string | null;
}

/** Reject an unbounded or malformed history read before any query runs. */
export function assertHistoryReadBounds({ limit, fromPosition }: { limit: number; fromPosition: number | undefined }): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ChatStoreError({ code: 'invalid-input' });
  if (fromPosition !== undefined && (!Number.isSafeInteger(fromPosition) || fromPosition < 0)) {
    throw new ChatStoreError({ code: 'invalid-input' });
  }
}

/** Project one history row; `events` is present (possibly undefined) only when tool events were asked for. */
export function toHistoryMessage(row: HistoryRow, { includeToolEvents }: { includeToolEvents: boolean }) {
  return { id: row.id, role: row.role as ChatMessage['role'], content: row.content,
    position: Number(row.position), createdAt: Number(row.created_at),
    ...(includeToolEvents ? { events: parseJsonOrUndef({ s: row.events_json }) } : {}),
  };
}

/** @throws {ChatStoreError} `invalid-input` for an out-of-range limit or an over-long/non-string query. */
export function assertHistoryListInputs({ limit, query }: { limit: number; query: unknown }, _optional = {}): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ChatStoreError({ code: 'invalid-input' });
  if (query !== undefined && (typeof query !== 'string' || query.length > 200)) {
    throw new ChatStoreError({ code: 'invalid-input' });
  }
}

export function updateOwnedMessageConflict(
  oc: OnConflictBuilder<ChatDatabase, "ai_chat_messages">,
  { dialect }: { dialect: 'sqlite' | 'postgres' },
) {
  return oc.column("id")
    .doUpdateSet((eb) => ({
      content: eb.ref("excluded.content"),
      events_json: eb.ref("excluded.events_json"),
      attachments_json: eb.ref("excluded.attachments_json"),
      run_id: eb.ref("excluded.run_id"),
      run_status: eb.ref("excluded.run_status"),
      started_at: eb.ref("excluded.started_at"),
      ended_at: eb.ref("excluded.ended_at"),
      // The rewrite's own stamp, never before the row's current one: the marker only moves forward.
      updated_at: nextUpdatedAt({ dialect, at: sql<number>`excluded.updated_at`, previous: sql<number>`ai_chat_messages.updated_at` }),
    }))
    .where((eb) => eb("ai_chat_messages.conversation_id", "=", eb.ref("excluded.conversation_id")));
}
