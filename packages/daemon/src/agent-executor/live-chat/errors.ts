/** Stable codes for live-chat launch failures, so a host can branch without parsing text. */
export type LiveChatErrorCode =
  | 'LIVE_CHAT_CONFIG_MISSING'
  | 'LIVE_CHAT_CHANGED'
  | 'LIVE_CHAT_CLOSED'
  | 'LIVE_CHAT_PEER_ACTIVE'
  | 'LIVE_CHAT_CONTROL_REFUSED'
  | 'LIVE_CHAT_TOOL_SERVER_FAILED'
  | 'LIVE_CHAT_CANCELLED'
  | 'LIVE_CHAT_LAUNCH_FAILED';

/** Only these fixed, actionable messages may be surfaced to the owner. Each carries a {@link LiveChatErrorCode}. */
export class LiveChatLaunchError extends Error {
  readonly code: LiveChatErrorCode;
  constructor(message: string, code: LiveChatErrorCode = 'LIVE_CHAT_LAUNCH_FAILED') {
    super(message);
    this.name = 'LiveChatLaunchError';
    this.code = code;
  }
}
