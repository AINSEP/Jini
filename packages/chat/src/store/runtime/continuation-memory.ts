import type { Clock } from '@jini-ai/core/primitives';
import type { ChatMessage } from '../../core/messages.js';
import { redactUserMessage } from '../../core/user-text-redaction.js';
import { ChatStoreError } from '../errors.js';
import type { ChatConversation, ChatStore, CreateChatConversationInput } from '../ports.js';

export type InMemoryContinuationChatStore = Pick<ChatStore, 'get' | 'create' | 'message' | 'messages' | 'appendMessage'>;

interface Entry {
  chat: ChatConversation;
  messages: Map<string, ChatMessage>;
}

/** One isolated transcript repository for an ephemeral owner scope. Allocate it once per scope. */
export function createInMemoryContinuationChatStore({ clock }: { clock: Clock }): InMemoryContinuationChatStore {
  const chats = new Map<string, Entry>();
  const messageOwners = new Map<string, string>();
  return {
    async create(input) {
      if (chats.has(input.id)) throw new ChatStoreError({ code: 'conflict' });
      const chat = newChat({ input, now: clock.nowMs() });
      chats.set(chat.id, { chat, messages: new Map() });
      return structuredClone(chat);
    },
    async get({ id }) { return structuredClone(chats.get(id)?.chat ?? null); },
    async message({ conversationId, messageId }) {
      return structuredClone(chats.get(conversationId)?.messages.get(messageId) ?? null);
    },
    async messages({ conversationId }, { includeEvents = true } = {}) {
      const messages = chats.get(conversationId)?.messages.values() ?? [];
      return Array.from(messages, message => projectMessage({ message, includeEvents }));
    },
    async appendMessage({ conversationId, message }) {
      const entry = chats.get(conversationId);
      if (!entry || (messageOwners.get(message.id) ?? conversationId) !== conversationId) return null;
      const prepared = redactUserMessage({ message }).message;
      const saved = structuredClone({ ...prepared, createdAt: message.createdAt ?? clock.nowMs() });
      entry.messages.set(saved.id, saved);
      messageOwners.set(saved.id, conversationId);
      entry.chat = { ...entry.chat, messageCount: entry.messages.size, updatedAt: clock.nowMs() };
      return structuredClone(saved);
    },
  };
}

function newChat({ input, now }: { input: CreateChatConversationInput; now: number }): ChatConversation {
  const { id, title, titleSource, expiresAt, forkedFrom, continuationContext } = input;
  return structuredClone({ id, title: title ?? null, titleSource: titleSource ?? 'fallback',
    messageCount: 0, createdAt: now, updatedAt: now,
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(forkedFrom === undefined ? {} : { forkedFrom }),
    ...(forkedFrom && continuationContext ? { continuationContext } : {}),
  });
}

function projectMessage({ message, includeEvents }: { message: ChatMessage; includeEvents: boolean | 'user' }): ChatMessage {
  const { events: _events, ...metadata } = message;
  return structuredClone(includeEvents === true || (includeEvents === 'user' && message.role === 'user') ? message : metadata);
}
