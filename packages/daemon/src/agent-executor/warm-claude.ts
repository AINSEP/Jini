/**
 * @deprecated One-release compatibility names from the Claude-only "warm" sessions (#50).
 * The implementation is `./live-chat/`; use `liveChats`, `liveChat` and `closeLiveChats` instead.
 */
export { chatPeerIdentity } from './live-chat/identity.js';
export { createLiveChatPool as createWarmClaudePool } from './live-chat/pool.js';
export { normalizeMcpServers } from './live-chat/adapters/claude-stream-json.js';
export { LiveChatLaunchError as WarmLaunchError } from './live-chat/errors.js';
export type { WarmClaudeOptions, WarmClaudePeerRecord } from './live-chat/options.js';
export type { LiveTurn as WarmTurn } from './live-chat/session.js';
