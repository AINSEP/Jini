import { useEffect, useRef, useState } from 'react';
import type { PaneEnvironment, PaneState, QueuedChatInput } from './chat-pane-state.hooks.js';
import { createChatQueueMemory, keepQueue, takeQueue, type ChatQueueMemory } from './queue-memory.js';
import { pendingNames } from './useQueuePersistence.hooks.js';

/** The host's memory, else the pane's own. A storage port already keeps every chat's queue, so it wins. */
export function useQueueMemoryOwner({ queueMemory, queueStorage }: {
  queueMemory: ChatQueueMemory | undefined; queueStorage: object | undefined;
}): ChatQueueMemory | undefined {
  const [own] = useState(createChatQueueMemory);
  return queueStorage ? undefined : queueMemory ?? own;
}

// Uploads are aborted with the chat they were staged in, so the message waits for its files.
function withoutLostUploads(input: QueuedChatInput, lost: string[] | undefined): QueuedChatInput {
  return lost?.length ? { ...input, needsReattach: [...(input.needsReattach ?? []), ...lost] } : input;
}

function parkQueue(memory: ChatQueueMemory, conversationId: string, state: PaneState): void {
  if (state.queuedConversationIdRef.current !== conversationId) return;
  const lost = pendingNames(state);
  // A live-delivered copy already reached its run; a stored queue drops it too.
  const inputs = state.storedQueuedInputs.filter(input => input.liveMessageId === undefined)
    .map(input => withoutLostUploads(input, lost.get(input.id)));
  keepQueue({ memory, conversationId, inputs, batchId: state.attachmentBatchIdRef.current });
}

/**
 * Parks the queue as its chat leaves the screen. Declare before the pane's upload abort and queue
 * cancellation: effect cleanups run in declaration order, and both forget what was waiting.
 */
export function useParkQueueOnLeave({ options, state }: Pick<PaneEnvironment, 'options' | 'state'>): void {
  const latest = useRef(state);
  latest.current = state;
  const { conversationId, queueMemory } = options;
  useEffect(() => {
    if (!queueMemory || !conversationId) return;
    return () => parkQueue(queueMemory, conversationId, latest.current);
  }, [queueMemory, conversationId]);
}

/** Hands a chat its parked queue. Declare after the effect that cancels the previous chat's queue. */
export function useTakeParkedQueue({ options, state }: Pick<PaneEnvironment, 'options' | 'state'>): void {
  const { conversationId, queueMemory } = options;
  useEffect(() => {
    if (!queueMemory || !conversationId) return;
    const parked = takeQueue({ memory: queueMemory, conversationId });
    if (!parked) return;
    state.queuedConversationIdRef.current = conversationId;
    // The files live under this batch; a later upload must join it, not start a second one.
    if (parked.inputs.some(input => input.attachments.length)) state.attachmentBatchIdRef.current = parked.batchId;
    state.setQueuedInputs(current => [...parked.inputs, ...current]);
  }, [queueMemory, conversationId]);
}
