import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';

type Pad = Record<string, never>;
type Awaitable<T> = T | Promise<T>;

export interface ConversationSummary {
  id: string;
  title: string | null;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

/** One transcript and audit store, independent of the run lifecycle. */
export interface ConversationStorePort<Message> {
  list(required: Pad, optional?: Pad): Awaitable<readonly ConversationSummary[]>;
  create(required: Pad, optional?: Pad): Awaitable<ConversationSummary>;
  rename(required: { id: string; title: string }, optional?: Pad): Awaitable<void>;
  /** Built-in stores notify the host even when removed through the store directly. */
  onRemoved?(listener: (input: { id: string }) => Promise<void>): () => void;
  remove(required: { id: string }, optional?: Pad): Awaitable<void>;
  loadMessages(required: { conversationId: string }, optional?: Pad): Awaitable<readonly Message[]>;
  saveMessage(required: { conversationId: string; message: Message }, optional?: Pad): Awaitable<void>;
  appendToolGap(required: { entry: ToolGapEntry }, optional?: Pad): Awaitable<void>;
  listToolGaps(required: Pad, optional?: { limit?: number }): Awaitable<readonly ToolGapEntry[]>;
}

export function conversationRemovalEvents() {
  const listeners = new Set<(input: { id: string }) => Promise<void>>();
  return {
    onRemoved(listener: (input: { id: string }) => Promise<void>) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async removed(input: { id: string }) {
      await Promise.all([...listeners].map(listener => listener(input)));
    },
  };
}
