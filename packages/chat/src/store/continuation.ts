import { ToolInputError } from '@jini-ai/core';
import type { Clock, IdGenerator } from '@jini-ai/core/primitives';
import { redactUserText } from '../core/user-text-redaction.js';
import type { ChatStore } from './ports.js';

export type ContinuationChatErrorCode = 'CHAT_NOT_LINKED' | 'CHAT_NOT_FOUND' | 'CHAT_MESSAGE_NOT_FOUND';

const messages: Record<ContinuationChatErrorCode, string> = {
  CHAT_NOT_LINKED: 'The requested chat is not linked as an ancestor of the current chat.',
  CHAT_NOT_FOUND: 'The chat was not found in the authenticated chat store.',
  CHAT_MESSAGE_NOT_FOUND: 'The specified message was not found in the requested chat.',
};

/** The code is also included in the message because tool transports serialize error text. */
export class ContinuationChatError extends ToolInputError {
  readonly code: ContinuationChatErrorCode;

  constructor({ code }: { code: ContinuationChatErrorCode }) {
    super({ message: `${code}: ${messages[code]}` });
    this.name = 'ContinuationChatError';
    this.code = code;
  }
}

/** Create a new owner-scoped chat with an origin and a prompt note committed in the same write. */
export async function createContinuationChat(
  { store, from, title }: {
    store: Pick<ChatStore, 'get' | 'create' | 'message' | 'messages'>;
    from: { sessionId: string; messageId: string };
    title?: string;
  },
  { clock = { nowMs: Date.now }, ids = { newId: () => globalThis.crypto.randomUUID() } }: { clock?: Clock; ids?: IdGenerator } = {},
): Promise<string> {
  const source = await store.get({ id: from.sessionId });
  if (!source) throw new ContinuationChatError({ code: 'CHAT_NOT_FOUND' });
  const message = await findSourceMessage({ store, from });
  if (!message) throw new ContinuationChatError({ code: 'CHAT_MESSAGE_NOT_FOUND' });
  const created = await store.create({
    id: ids.newId(),
    ...(title === undefined ? {} : { title, titleSource: 'manual' }),
    // A continuation of expiring history stays subject to its source's retention deadline.
    ...(source.expiresAt === undefined ? {} : { expiresAt: source.expiresAt }),
    forkedFrom: { sessionId: from.sessionId, messageId: from.messageId, at: clock.nowMs() },
    continuationContext: continuationContext({ sourceTitle: source.title, sessionId: from.sessionId }),
  });
  return created.id;
}

function continuationContext({ sourceTitle, sessionId }: { sourceTitle: string | null; sessionId: string }) {
  const label = redactUserText({ text: sourceTitle?.trim() || 'Untitled chat' }).text.slice(0, 200);
  const note = `This chat continued from ${JSON.stringify(label)}. Use read_past_chat with sessionId ${JSON.stringify(sessionId)} to read that conversation.`;
  return { sourceTitle, note };
}

async function findSourceMessage({ store, from }: {
  store: Pick<ChatStore, 'message' | 'messages'>;
  from: { sessionId: string; messageId: string };
}) {
  const conversationId = from.sessionId;
  if (store.message) return store.message({ conversationId, messageId: from.messageId });
  const transcript = await store.messages({ conversationId }, { includeEvents: false });
  return transcript.find(message => message.id === from.messageId);
}
