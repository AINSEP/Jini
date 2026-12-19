export { createLiveChatPool, DEFAULT_LIVE_CHAT_LIMIT, type LiveChatPool, type LiveChatSlot } from '@jini-ai/core/contracts/agents/live-chat-session';

/** The fixed text a run sees when the pool is full and nothing is idle. */
export function liveChatPoolFullDetail({ limit }: { limit: number }): string {
  return `All ${limit} live chats are busy. This answer will disconnect when it finishes.`;
}
