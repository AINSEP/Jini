import { createClaudeLiveSession } from './defs/claude/live-chat-session.js';

export {
  legacyWarmIdleMs, legacyWarmOption, legacyWarmLaunchSlot,
  type WarmClaudeOptions as LegacyWarmOptions, type WarmClaudePeerRecord as LegacyWarmPeerRecord,
} from './live-chat-compat.js';
export { LiveChatLaunchError, legacyLiveChatBusyMessage, toWarmChatError, type LiveChatErrorCode } from './live-chat-errors.js';
export { createLiveChatPool, DEFAULT_LIVE_CHAT_LIMIT, type LiveChatPool, type LiveChatSlot } from './live-chat-pool.js';
export type { BoundLiveTurn, Frame, RuntimeLiveSession, RuntimeLiveSessionFactory, RuntimeLiveSessionPorts } from './live-chat-session.js';

export function runtimeLiveSessionFor(transport: string) {
  // Only the stream-json adapter implements the owner-turn permission handshake today.
  return transport === 'claude-stream-json' ? createClaudeLiveSession : undefined;
}
export function runtimeLiveStreamMatches({ transport, format, prompt }: { transport: string; format: string; prompt: string | undefined }) {
  return transport === 'claude-stream-json' && format === 'claude-stream-json' && prompt === 'stream-json';
}
