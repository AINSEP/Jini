import { useState } from 'react';
import type { MessageSaveReport, MessageSaveResult } from './assistant-chats-contracts.js';

type Failure = Exclude<MessageSaveResult, { outcome: 'saved' }>;
const empty: ReadonlyMap<string, Failure> = new Map();

/** Keep transient write state separate from the messages that trigger persistence. */
export function useMessageSaveFailures(activeId: string | null) {
  const [byChat, setByChat] = useState(() => new Map<string, ReadonlyMap<string, Failure>>());
  function record({ conversationId, messageId, result, superseded }: MessageSaveReport) {
    if (superseded) return;
    setByChat(previous => {
      const current = previous.get(conversationId);
      if (result.outcome === 'saved' && !current?.has(messageId)) return previous;
      const messages = new Map(current);
      if (result.outcome === 'saved') messages.delete(messageId);
      else messages.set(messageId, result);
      const next = new Map(previous);
      if (messages.size) next.set(conversationId, messages);
      else next.delete(conversationId);
      return next;
    });
  }
  return { record, messageSaveFailures: activeId === null ? empty : byChat.get(activeId) ?? empty };
}
