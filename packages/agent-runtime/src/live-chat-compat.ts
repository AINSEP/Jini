import type { LiveChatPool } from './live-chat-pool.js';

export { createLiveChatPool as createWarmClaudePool } from './live-chat-pool.js';

export const legacyWarmOption = 'warmClaude';
export const legacyWarmLaunchSlot = 'warmClaudeLaunch';

/** Keep the one-hour idle used by legacy warm-chat hosts. */
export const legacyWarmIdleMs = 60 * 60_000;

export interface WarmClaudePeerRecord { uuid: string; sender: string; text: string; runId: string; reply?: string }

/** @deprecated Use the daemon's live chat options. */
export interface WarmClaudeOptions {
  hold(): () => void;
  revoke?(input: { runId: string }): void;
  persist(input: WarmClaudePeerRecord): Promise<void>;
  pool?: LiveChatPool;
  scheduler?: { schedule(input: { delayMs: number; callback: () => void }): () => void };
}
