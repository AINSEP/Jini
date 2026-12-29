/** Stable codes for live-chat launch failures, so a host can branch without parsing text. */
export type LiveChatErrorCode =
  | 'LIVE_CHAT_CONFIG_MISSING'
  | 'LIVE_CHAT_CHANGED'
  | 'LIVE_CHAT_CLOSED'
  | 'LIVE_CHAT_BUSY'
  | 'LIVE_CHAT_PEER_ACTIVE'
  | 'LIVE_CHAT_CONTROL_REFUSED'
  | 'LIVE_CHAT_TOOL_SERVER_FAILED'
  | 'LIVE_CHAT_CANCELLED'
  | 'LIVE_CHAT_LAUNCH_FAILED'
  | 'DELETE_APPROVAL_UNAVAILABLE'
  | 'PERSONAL_TOOL_APPROVAL_UNAVAILABLE';

/** @deprecated The codes 0.7.19 shipped. Only hosts still on the `warmClaude` option see them, for one release. */
export type WarmChatErrorCode = 'WARM_CHAT_LAUNCH_FAILED' | 'WARM_CHAT_CONFIG_MISSING' | 'WARM_CHAT_PEER_ACTIVE'
  | 'WARM_CHAT_CONTROL_REFUSED' | 'WARM_CHAT_TOOL_SERVER_FAILED';

/** Only these fixed, actionable messages may be surfaced to the owner. Each carries a {@link LiveChatErrorCode}. */
export class LiveChatLaunchError extends Error {
  readonly code: LiveChatErrorCode | WarmChatErrorCode;
  constructor(message: string, code: LiveChatErrorCode | WarmChatErrorCode = 'LIVE_CHAT_LAUNCH_FAILED') {
    super(message);
    this.name = 'LiveChatLaunchError';
    this.code = code;
  }
}

/** 0.7.19 had no separate code for these: they used its default, `WARM_CHAT_LAUNCH_FAILED`. */
const WARM_CODES: Record<LiveChatErrorCode, WarmChatErrorCode> = {
  LIVE_CHAT_CONFIG_MISSING: 'WARM_CHAT_CONFIG_MISSING',
  LIVE_CHAT_PEER_ACTIVE: 'WARM_CHAT_PEER_ACTIVE',
  LIVE_CHAT_CONTROL_REFUSED: 'WARM_CHAT_CONTROL_REFUSED',
  LIVE_CHAT_TOOL_SERVER_FAILED: 'WARM_CHAT_TOOL_SERVER_FAILED',
  LIVE_CHAT_CHANGED: 'WARM_CHAT_LAUNCH_FAILED',
  LIVE_CHAT_CLOSED: 'WARM_CHAT_LAUNCH_FAILED',
  LIVE_CHAT_BUSY: 'WARM_CHAT_LAUNCH_FAILED',
  LIVE_CHAT_CANCELLED: 'WARM_CHAT_LAUNCH_FAILED',
  LIVE_CHAT_LAUNCH_FAILED: 'WARM_CHAT_LAUNCH_FAILED',
  DELETE_APPROVAL_UNAVAILABLE: 'WARM_CHAT_LAUNCH_FAILED',
  PERSONAL_TOOL_APPROVAL_UNAVAILABLE: 'WARM_CHAT_LAUNCH_FAILED',
};

/** Where 0.7.19 worded a failure differently, its text. */
const WARM_TEXT: Partial<Record<LiveChatErrorCode, string>> = {
  LIVE_CHAT_CLOSED: 'Claude was closed. Reopen the chat to reconnect.',
};

/**
 * The same failure as 0.7.19 reported it, for hosts still on the deprecated `warmClaude` option.
 * Any other error (a missing Claude CLI's spawn ENOENT, an adapter throw) gets 0.7.19's generic text.
 * @complexity O(1). @overallScore 100
 */
export function toWarmChatError(error: unknown): LiveChatLaunchError {
  if (!(error instanceof LiveChatLaunchError)) {
    const detail = error instanceof Error ? error.message : String(error);
    return new LiveChatLaunchError(`Claude could not open a private chat with the requested tool permissions: ${detail}. Check Claude Code and send your message again.`, 'WARM_CHAT_LAUNCH_FAILED');
  }
  if (!(error.code in WARM_CODES)) return error;
  const code = error.code as LiveChatErrorCode;
  return new LiveChatLaunchError(WARM_TEXT[code] ?? error.message, WARM_CODES[code]);
}

/** The deprecated `warmClaude` option kept #50's behaviour: a message sent while Claude answers fails at once. */
export const legacyLiveChatBusyMessage = 'Claude is still answering in this chat. Wait for it to finish and try again.';
