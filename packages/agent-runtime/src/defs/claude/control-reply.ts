/** A stream-json control request: how long to wait, what came back and the error for a failure. */
import type { Frame, LiveChatLaunchError, RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';

/** One control request's outcome: Claude's refusal text, if any, and its per-server errors.
 * `timeoutMs` is set instead when the local deadline expired before a reply. */
export type ControlReply = { ok: boolean; timeoutMs?: number; error?: string; errors: Record<string, string>; body?: Frame | undefined };

export const CONTROL_TIMEOUT_MS = 15_000;
// Starting tool servers can take longer than a status request under load.
export const SETUP_TIMEOUT_MS = 120_000;

export function controlFailure({ ports, what, reply }: {
  readonly ports: Pick<RuntimeLiveSessionPorts<never>, 'launchError'>; readonly what: string; readonly reply: ControlReply;
}): LiveChatLaunchError {
  if (reply.timeoutMs !== undefined) {
    return ports.launchError(
      `Claude Code timed out setting up ${what} for this chat: no reply within ${reply.timeoutMs / 1_000} seconds. If your machine is busy, try again when it has less work running.`,
      'LIVE_CHAT_CONTROL_TIMEOUT',
    );
  }
  return ports.launchError(`Claude Code refused ${what} for this chat: ${reply.error ?? 'no reason given'}. Send your message again; if it keeps failing, report this message with your Claude Code version.`, 'LIVE_CHAT_CONTROL_REFUSED');
}
