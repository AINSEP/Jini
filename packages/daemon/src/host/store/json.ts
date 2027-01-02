import { conversationRemovalEvents } from './removal.js';
import { prepareMessageForStorage, reportPreparedMessage, type MessagePreparationOptions } from '@jini-ai/core/chat-storage';
import type { Clock } from '@jini-ai/core/primitives';
import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import type { FileLockOptions, JsonFileRead } from '@jini-ai/core/contracts/site/fs-durable-json';
import { decodeToolGapEntry } from '../../core/tool-gaps.js';
import type { ConversationStorePort, ConversationSummary } from '../conversation-store.js';

type Pad = Record<string, never>;
type TranscriptMessage = { id: string; role: string; content: string };
/** The read, write and lock slice of the durable JSON file contract; the host injects the file. */
export interface JsonConversationFilePort {
  read(required: Pad): JsonFileRead;
  write(required: { value: unknown }): void;
  withLock<T>(required: { critical: () => T }, optional?: FileLockOptions): T;
}
export type ConversationIdPort = (required: Pad, optional?: Pad) => string;

type StoredConversation<Message> = Omit<ConversationSummary, 'messageCount'> & { messages: readonly Message[] };
type StoredFile<Message> = { conversations: StoredConversation<Message>[]; toolGaps: ToolGapEntry[] };
type JsonPayload = { conversations?: unknown; toolGaps?: unknown };

function readPayload({ read }: { read: JsonFileRead }, _optional: Pad = {}): JsonPayload | null {
  return read.state === 'ok' ? read.value as JsonPayload | null : null;
}

function readConversations<Message>({ value }: { value: JsonPayload | null }, _optional: Pad = {}): StoredConversation<Message>[] {
  // The host owns the message shape. Preserve the full legacy rows instead of projecting their fields.
  const rows = value?.conversations;
  return Array.isArray(rows) ? rows as StoredConversation<Message>[] : [];
}

function readToolGaps({ value }: { value: JsonPayload | null }, _optional: Pad = {}): ToolGapEntry[] {
  const rows = value?.toolGaps;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((entry: unknown) => {
    const decoded = decodeToolGapEntry({ json: JSON.stringify(entry) });
    return decoded === null ? [] : [decoded];
  });
}

/** Read one snapshot under the lock. A failed read is never permission to replace existing bytes. */
function mutateFile<Message, Result>({ file, change }: {
  file: JsonConversationFilePort; change: (required: StoredFile<Message>) => Result;
}, _optional: Pad = {}): Result {
  return file.withLock({ critical: () => {
    const read = file.read({});
    if (read.state === 'unreadable') throw new Error('Conversation data is unreadable. Nothing was written.');
    const value = readPayload({ read });
    const snapshot: StoredFile<Message> = { conversations: readConversations({ value }), toolGaps: readToolGaps({ value }) };
    const result = change(snapshot);
    file.write({ value: snapshot });
    return result;
  } });
}

function summarize({ row }: { row: StoredConversation<unknown> }, _optional: Pad = {}): ConversationSummary {
  const { id, title, createdAt, updatedAt, messages } = row;
  return { id, title, createdAt, updatedAt, messageCount: messages.length };
}

function updateConversation<Message>({ snapshot, id, now, change }: {
  snapshot: StoredFile<Message>; id: string; now: Clock['nowMs'];
  change: (required: { row: StoredConversation<Message> }) => StoredConversation<Message>;
}, _optional: Pad = {}): void {
  const index = snapshot.conversations.findIndex(row => row.id === id);
  const row = snapshot.conversations[index];
  if (row === undefined) throw new Error(`Conversation ${id} does not exist.`);
  const changed = change({ row });
  snapshot.conversations = snapshot.conversations.with(index, { ...changed, updatedAt: now() });
}

function titleFrom({ message }: { message: TranscriptMessage }, _optional: Pad = {}): string | null {
  if (message.role !== 'user') return null;
  const title = message.content.trim().split('\n', 1).join('').slice(0, 60);
  return title === '' ? null : title;
}

function upsertMessage<Message extends TranscriptMessage>({ row, message }: {
  row: StoredConversation<Message>; message: Message;
}, _optional: Pad = {}): StoredConversation<Message> {
  const index = row.messages.findIndex(existing => existing.id === message.id);
  const messages = index < 0 ? [...row.messages, message] : row.messages.with(index, message);
  return { ...row, messages, title: row.title ?? titleFrom({ message }) };
}

/** Save the prepared form of a message, then report masked user text once the file holds it. */
function saveMessage<Message extends TranscriptMessage>({ file, now, conversationId, message }: {
  file: JsonConversationFilePort; now: Clock['nowMs']; conversationId: string; message: Message;
}, options: MessagePreparationOptions = {}): void {
  const prepared = prepareMessageForStorage({ message }, options);
  mutateFile<Message, void>({ file, change: snapshot => updateConversation({
    snapshot, id: conversationId, now, change: ({ row }) => upsertMessage({ row, message: prepared.message }),
  }) });
  reportPreparedMessage(prepared, options);
}

/** JSON transcript and bounded audit storage over a host-owned durable file.
 * @complexity O(file size) to read and write; listing additionally sorts the conversation summaries. */
export function createJsonConversationStore<Message extends TranscriptMessage>(
  { file, now, newId }: { file: JsonConversationFilePort; now: Clock['nowMs']; newId: ConversationIdPort },
  preparation: MessagePreparationOptions = {},
): ConversationStorePort<Message> {
  const read = () => readPayload({ read: file.read({}) });
  const events = conversationRemovalEvents();
  return {
    onRemoved: events.onRemoved,
    list: (_required, _optional = {}) => readConversations({ value: read() })
      .map(row => summarize({ row })).sort((a, b) => b.updatedAt - a.updatedAt),
    create: (_required, _optional = {}) => mutateFile<Message, ConversationSummary>({ file, change: snapshot => {
      const at = now();
      const row = { id: newId({}), title: null, createdAt: at, updatedAt: at, messages: [] };
      snapshot.conversations = [...snapshot.conversations, row];
      return summarize({ row });
    } }),
    rename: ({ id, title }, _optional = {}) => mutateFile<Message, void>({ file, change: snapshot =>
      updateConversation({ snapshot, id, now, change: ({ row }) => ({ ...row, title }) }) }),
    remove: ({ id }, _optional = {}) => {
      mutateFile<Message, void>({ file, change: snapshot => {
        snapshot.conversations = snapshot.conversations.filter(row => row.id !== id);
      } });
      return events.removed({ id });
    },
    loadMessages: ({ conversationId }, _optional = {}) => readConversations<Message>({ value: read() })
      .find(row => row.id === conversationId)?.messages ?? [],
    saveMessage: ({ conversationId, message }, _optional = {}) => saveMessage({ file, now, conversationId, message }, preparation),
    appendToolGap: ({ entry }, _optional = {}) => mutateFile<Message, void>({ file, change: snapshot => {
      snapshot.toolGaps = [...snapshot.toolGaps.filter(gap => gap.id !== entry.id), entry].slice(-1000);
    } }),
    listToolGaps: (_required, { limit = 100 } = {}) => {
      const size = Number.isNaN(limit) ? 100 : Math.max(1, Math.min(200, Math.trunc(limit)));
      return readToolGaps({ value: read() }).slice(-size).reverse();
    },
  };
}
