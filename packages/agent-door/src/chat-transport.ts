import { observedRunHandlers } from '@jini-ai/core/primitives';
import type { ChatTransport, StartRunInput } from '@jini-ai/chat/core';
import type { ChatReceipt, DoorChat } from './contracts.js';
import { createSession } from './session.js';

export type ChatContext = Partial<Pick<StartRunInput, 'history' | 'agentId' | 'conversationId' | 'attachments' | 'folders' | 'context'>>;

export function fromChatTransport(transport: ChatTransport, context: () => ChatContext): DoorChat {
  const lifetime = new AbortController();
  const session = createSession(async input => {
    const defaults = context();
    const scopedId = defaults.context?.['conversationId'];
    const conversationId = input.conversationId ?? defaults.conversationId ?? (typeof scopedId === 'string' ? scopedId : null);
    const attemptId = crypto.randomUUID();
    const userMessageId = crypto.randomUUID();
    const cancel = new AbortController();
    // Give each subscription a separate signal and let the host adopt a first-turn
    // conversation before falling back to a local identity.
    const signal = AbortSignal.any([lifetime.signal]);
    const start: StartRunInput = {
      ...defaults, conversationId, attemptId, userMessageId, assistantMessageId: attemptId,
      history: [...(defaults.history ?? []), { id: userMessageId, role: 'user', content: input.text }],
      context: { ...defaults.context, ...(conversationId ? { conversationId } : {}) }, signal, cancelSignal: cancel.signal,
    };
    return new Promise<ChatReceipt>((resolve, reject) => {
      let current: string | undefined;
      const sink = session.begin({ conversationId, attemptId, signal,
        fetchStatus: id => transport.fetchRunStatus(id),
        stop: async () => {
          cancel.abort();
          if (current) await transport.stopRun(current);
        },
      }, resolve, () => crypto.randomUUID());
      const handlers = observedRunHandlers({ runId: () => current, sink: update => {
        if (update.kind === 'duplicate') reject(new Error('Duplicate attempt was not admitted'));
        if (update.kind === 'accepted') current = update.runId;
        sink(update);
      } });
      const abort = () => reject(new Error('Chat detached'));
      signal.addEventListener('abort', abort, { once: true });
      transport.startRun(start, handlers).then(({ runId }) => {
        if (!current) { current = runId; sink({ kind: 'accepted', runId }); }
      }, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }, () => {
    const id = context().conversationId;
    return id ? [id] : [];
  });
  return { ...session.chat, close() { session.chat.close(); lifetime.abort(); } };
}
