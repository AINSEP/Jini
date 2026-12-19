/**
 * @deprecated One-release compatibility names from the Claude-only "warm" sessions (#50).
 * The implementation is `./live-chat/`; use `liveChats`, `liveChat` and `closeLiveChats` instead.
 */
import type { LiveChatPool } from './live-chat-pool.js';

export { createLiveChatPool as createWarmClaudePool } from './live-chat-pool.js';

export const legacyWarmOption = 'warmClaude';
export const legacyWarmLaunchSlot = 'warmClaudeLaunch';

/** The `warmClaude` alias keeps its shipped one-hour idle until hosts move to `liveChats`. */
export const legacyWarmIdleMs = 60 * 60_000;

/** The legacy peer record shape `warmClaude.persist` receives. */
export interface WarmClaudePeerRecord { uuid: string; sender: string; text: string; runId: string; reply?: string }

/** @deprecated One-release alias of {@link LiveChatsOptions}. Keeps the one-hour idle and the old `persist` shape. */
export interface WarmClaudeOptions {
  hold(): () => void;
  revoke?(input: { runId: string }): void;
  persist(input: WarmClaudePeerRecord): Promise<void>;
  pool?: LiveChatPool;
  scheduler?: { schedule(input: { delayMs: number; callback: () => void }): () => void };
}
