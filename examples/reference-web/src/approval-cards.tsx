/** Draws the daemon's delete and payment approval cards in the chat and posts the person's answer. */
import { createMcpUiToolCaller, registerMcpUiSurfaceRenderer } from '@jini-ai/chat/react';

/** `@jini-ai/server/approval-cards`' `APPROVAL_CARD_ANSWER_PATH`; that module is Node-only. */
export const APPROVAL_CARD_ANSWER_PATH = '/api/approval-cards/answer';

export function registerApprovalCardRenderer(): () => void {
  return registerMcpUiSurfaceRenderer({
    sandboxProxyUrl: new URL('/sandbox_proxy.html', globalThis.location.href),
    onToolCall: createMcpUiToolCaller(
      { baseUrl: '', fetch: (input, init) => globalThis.fetch(input, init) },
      { path: APPROVAL_CARD_ANSWER_PATH },
    ),
  });
}
