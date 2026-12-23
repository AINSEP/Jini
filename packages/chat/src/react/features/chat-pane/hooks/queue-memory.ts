/**
 * @file Queues waiting in chats that are not on screen, for hosts with no queue storage port.
 * Whoever outlives the pane creates one; the pane parks its queue there when it leaves a chat and
 * takes it back on return. Memory only, so a page reload empties it.
 */
import type { QueuedChatInput } from './chat-pane-state.hooks.js';

export interface ChatQueueMemory {
  /** Written and read only by the pane, keyed by conversation id. A host just passes this along. */
  readonly conversations: Map<string, unknown>;
  /** Forgets a deleted conversation. A pane that leaves it afterwards keeps nothing. */
  release(input: { conversationId: string }): void;
}

interface HeldQueue {
  inputs: QueuedChatInput[];
  batchId: string;
  /** Ids with a send still in progress. A second pane must not be handed them. */
  sending: Set<string>;
  released: boolean;
}

function emptyQueue(released: boolean): HeldQueue {
  return { inputs: [], batchId: '', sending: new Set(), released };
}

function heldQueue(memory: ChatQueueMemory, conversationId: string): HeldQueue {
  const existing = memory.conversations.get(conversationId) as HeldQueue | undefined;
  if (existing) return existing;
  const created = emptyQueue(false);
  memory.conversations.set(conversationId, created);
  return created;
}

export function createChatQueueMemory(): ChatQueueMemory {
  const conversations = new Map<string, unknown>();
  return {
    conversations,
    release: ({ conversationId }) => { conversations.set(conversationId, emptyQueue(true)); },
  };
}

export function keepQueue({ memory, conversationId, inputs, batchId }: {
  memory: ChatQueueMemory; conversationId: string; inputs: readonly QueuedChatInput[]; batchId: string;
}): void {
  const held = heldQueue(memory, conversationId);
  if (held.released) return;
  const known = new Set(held.inputs.map(input => input.id));
  const added = inputs.filter(input => !known.has(input.id));
  if (!added.length) return;
  held.inputs = [...held.inputs, ...added];
  held.batchId = batchId;
}

export function takeQueue({ memory, conversationId }: { memory: ChatQueueMemory; conversationId: string }) {
  const held = heldQueue(memory, conversationId);
  const inputs = held.inputs.filter(input => !held.sending.has(input.id));
  if (!inputs.length) return undefined;
  held.inputs = held.inputs.filter(input => held.sending.has(input.id));
  return { inputs, batchId: held.batchId };
}

/** Marks inputs as on their way. Call the result once the outcome is known; only the first call counts. */
export function beginQueueSend({ memory, conversationId, ids }: {
  memory: ChatQueueMemory | undefined; conversationId: string | null | undefined; ids: ReadonlySet<string>;
}): (outcome: { accepted: boolean }) => void {
  if (!memory || !conversationId) return () => {};
  const held = heldQueue(memory, conversationId);
  for (const id of ids) held.sending.add(id);
  let settled = false;
  return ({ accepted }) => {
    if (settled) return;
    settled = true;
    for (const id of ids) held.sending.delete(id);
    if (accepted) held.inputs = held.inputs.filter(input => !ids.has(input.id));
  };
}
