import { err, ok } from '@jini-ai/core/contracts/server';
import { defineJsonRoute } from './adapter.js';
import type { JsonRouteSpec } from './types.js';

/** The executor capability this route calls; structurally `AgentExecutor['closeLiveChats']` from `@jini-ai/daemon`. */
export type CloseLiveChats = (input: { chatId?: string; principalId?: string; idleOnly?: boolean }) => Promise<void>;

/**
 * Per-request deps. `principalId` comes from the host's authenticated session, never from the body,
 * so a caller can only close its own chats. `closeLiveChats` is absent when the host runs no live chats.
 */
export interface CloseLiveChatDeps {
  readonly principalId: string;
  readonly closeLiveChats?: CloseLiveChats | undefined;
}

/** What the route answers: whether a live-chat registry existed to close anything in. */
export interface CloseLiveChatResult { readonly closed: boolean }

const CHAT_ID_LIMIT = 256;

/**
 * Close one chat's live agent process, for example when its tab closes or its tool access is lowered.
 * The chat's peer address stays held while the chat sleeps; the next owner message wakes it again.
 * Body: `{ chatId: string, idleOnly?: boolean }`. `idleOnly` leaves a chat that is answering alone.
 * Answers `{ closed: false }` when the host has no live chats, so a host can mount it unconditionally.
 * @complexity O(1) plus the executor's close. @overallScore 100
 * @example mountJsonRoute({ app, spec: defineCloseLiveChatRoute({ path: '/api/chat-session/close' }), deps: req => ({ principalId: req.user.id, closeLiveChats: executor.closeLiveChats }) })
 */
export function defineCloseLiveChatRoute({ path }: { path: string }): JsonRouteSpec<{ chatId: string; idleOnly: boolean }, CloseLiveChatResult, CloseLiveChatDeps> {
  return defineJsonRoute<{ chatId: string; idleOnly: boolean }, CloseLiveChatResult, CloseLiveChatDeps>({
    method: 'post', path,
    parse: raw => {
      const body = raw.body as { chatId?: unknown; idleOnly?: unknown } | null | undefined;
      const chatId = body?.chatId;
      if (typeof chatId !== 'string' || !chatId || chatId.length > CHAT_ID_LIMIT) {
        return err({ error: { code: 'VALIDATION_FAILED', message: `Send the chat to close as "chatId", a non-empty string of at most ${CHAT_ID_LIMIT} characters. (LIVE_CHAT_CLOSE_INVALID)` } });
      }
      if (body?.idleOnly !== undefined && typeof body.idleOnly !== 'boolean') {
        return err({ error: { code: 'VALIDATION_FAILED', message: '"idleOnly" must be true or false when it is sent. (LIVE_CHAT_CLOSE_INVALID)' } });
      }
      return ok({ value: { chatId, idleOnly: body?.idleOnly === true } });
    },
    handle: async ({ input, deps }) => {
      if (!deps.closeLiveChats) return ok({ value: { closed: false } });
      await deps.closeLiveChats({ chatId: input.chatId, principalId: deps.principalId, ...(input.idleOnly ? { idleOnly: true } : {}) });
      return ok({ value: { closed: true } });
    },
  }, { requireSameOrigin: true, maxBodyBytes: 4096 });
}
