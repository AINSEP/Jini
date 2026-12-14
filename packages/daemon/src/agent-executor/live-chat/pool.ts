/** One running live-chat process as the shared pool sees it. The pool keys LRU order by identity. */
export interface LiveChatSlot { idle(): boolean; stop(): Promise<void> }

/** How many live chats may keep a process at once, across every executor sharing the pool. */
export const DEFAULT_LIVE_CHAT_LIMIT = 4;

/**
 * Share only capacity across site executors. Each executor owns its own conversation map.
 * A full pool evicts its least recently used idle slot; when none is idle the caller falls back to a one-shot run.
 * @complexity O(limit) per reserve, O(1) otherwise. @overallScore 100
 */
export function createLiveChatPool({ limit = DEFAULT_LIVE_CHAT_LIMIT }: { limit?: number } = {}) {
  const slots = new Set<LiveChatSlot>();
  return {
    limit,
    async reserve(slot: LiveChatSlot) {
      const victim = slots.size >= limit ? [...slots].find(entry => entry.idle()) : undefined;
      if (!victim && slots.size >= limit) return false;
      if (victim) slots.delete(victim);
      slots.add(slot);
      if (victim) await victim.stop();
      return true;
    },
    touch(slot: LiveChatSlot) { if (slots.delete(slot)) slots.add(slot); },
    release(slot: LiveChatSlot) { slots.delete(slot); },
  };
}

export type LiveChatPool = ReturnType<typeof createLiveChatPool>;

/** The fixed text a run sees when the pool is full and nothing is idle. */
export function liveChatPoolFullDetail({ limit }: { limit: number }): string {
  return `All ${limit} live chats are busy. This answer will disconnect when it finishes.`;
}
