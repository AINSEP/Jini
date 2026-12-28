import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { buildForkSeed, ForkMessageError, planMessageFork, type ForkLimits, type ForkSummaryPort } from '../../core/fork-from-message.js';
import type { ChatMessage } from '../../core/messages.js';

type Source = { activeId: string | null; paneKey: string; initialMessages: readonly ChatMessage[] };
type ForkPort<Conversation extends { id: string }> = {
  create(title: string): Promise<Conversation>;
  save(input: { conversationId: string; message: ChatMessage }): Promise<void>;
  remove(id: string): Promise<void>;
  select(conversation: Conversation): void;
};

type SourceHref = (required: { conversationId: string }) => string;

async function seedFork<Conversation extends { id: string }>({ port, title, summary, signal, sourceId, sourceHref }: {
  port: ForkPort<Conversation>; title: string; summary: string; signal: AbortSignal; sourceId: string; sourceHref: SourceHref | undefined;
}) {
  signal.throwIfAborted();
  const conversation = await port.create(title);
  try {
    signal.throwIfAborted();
    await port.save({ conversationId: conversation.id, message: buildForkSeed({ summary, conversationId: conversation.id }, { sourceHref: sourceHref?.({ conversationId: sourceId }) }) });
    signal.throwIfAborted();
  } catch (error) {
    // Avoid leaving an empty or stale fork behind after a failed write or conversation switch.
    await port.remove(conversation.id).catch(() => undefined);
    throw error;
  }
  port.select(conversation);
}

/** Capture the live transcript and seed a durable conversation through host ports. */
export function useForkFromMessage<Conversation extends { id: string }>({ source, port, summarize, limits, sourceHref }: {
  source: Source; port: ForkPort<Conversation>; summarize?: ForkSummaryPort | undefined;
  /** Bound what is carried over. Omitted, the whole transcript up to the message is. */
  limits?: ForkLimits | undefined;
  /** The host's own link to a source conversation, put at the top of the seed. */
  sourceHref?: SourceHref | undefined;
}) {
  const { activeId, paneKey, initialMessages } = source;
  const live = useRef<{ paneKey: string; messages: readonly ChatMessage[] } | undefined>(undefined);
  const pending = useRef<AbortController | undefined>(undefined);
  const [failure, setFailure] = useState<{ paneKey: string; error: ForkMessageError }>();
  useLayoutEffect(() => () => {
    pending.current?.abort();
    pending.current = undefined;
  }, [activeId, paneKey]);

  async function onForkFromMessage({ sessionId, messageId }: { sessionId: string; messageId: string }) {
    // Keep one create in flight until selection commits or the fork fails.
    if (pending.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setFailure(undefined);
    try {
      if (!activeId || activeId !== sessionId) throw new ForkMessageError('The source chat changed. Open it and try again.', 'FORK_SOURCE_MISSING');
      const plan = planMessageFork({ messages: live.current?.paneKey === paneKey ? live.current.messages : initialMessages, messageId }, { limits });
      const summary = summarize ? await summarize({ excerpts: plan.excerpts, signal }) : plan.summary;
      await seedFork({ port, title: plan.title, summary, signal, sourceId: sessionId, sourceHref });
    } catch (cause) {
      if (signal.aborted) return;
      const error = cause instanceof ForkMessageError ? cause : new ForkMessageError('Could not open the new chat. Please try again.', 'FORK_CREATE_FAILED');
      pending.current = undefined;
      setFailure({ paneKey, error });
    }
  }

  const observeMessages = useCallback((messages: readonly ChatMessage[]) => {
    live.current = { paneKey, messages };
  }, [paneKey]);
  return { error: failure?.paneKey === paneKey ? failure.error : undefined, onForkFromMessage, observeMessages };
}
