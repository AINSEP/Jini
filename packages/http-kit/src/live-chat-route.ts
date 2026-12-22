import { err, ok, type ServerApiError } from '@jini-ai/core/contracts/server';
import { defineJsonRoute } from './adapter.js';
import type { JsonRouteSpec } from './types.js';

/** The executor capability this route calls; structurally `AgentExecutor['closeLiveChats']` from `@jini-ai/daemon`. */
export type CloseLiveChats = (input: { chatId?: string; principalId?: string; idleOnly?: boolean }) => Promise<void>;

/**
 * Per-request deps. `principalId` comes from the host's authenticated session, never from the body,
 * so a caller can only close its own chats unless the host says otherwise. `closeLiveChats` is absent
 * when the host runs no live chats.
 */
export interface CloseLiveChatDeps {
  readonly principalId: string;
  readonly closeLiveChats?: CloseLiveChats | undefined;
  /** May this caller close another person's chats? `principalId` is absent when it asks for
   *  everyone's. Leaving this out refuses both. */
  readonly canCloseOthers?: ((input: { readonly principalId?: string }) => boolean | Promise<boolean>) | undefined;
}

/** What the route answers: whether a live-chat registry existed to close anything in. */
export interface CloseLiveChatResult { readonly closed: boolean }

/** A parsed request. No `chatIds` means every chat of `principalId`, or of everyone with `everyone`. */
export interface CloseLiveChatRequest {
  readonly chatIds?: readonly string[];
  /** Whose chats; the caller's own when absent. */
  readonly principalId?: string;
  readonly everyone?: boolean;
  readonly idleOnly: boolean;
}

const ID_LIMIT = 256;
const CHAT_COUNT_LIMIT = 100;

type CloseBody = { chatId?: unknown; chatIds?: unknown; principalId?: unknown; everyone?: unknown; idleOnly?: unknown };

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= ID_LIMIT;
}

function invalid(message: string) {
  const error: ServerApiError = { code: 'VALIDATION_FAILED', message: `${message} (LIVE_CHAT_CLOSE_INVALID)` };
  return err({ error });
}

const ONE_CHAT = `Send the chat to close as "chatId", a non-empty string of at most ${ID_LIMIT} characters.`;
const MANY_CHATS = `Send "chatIds" alone, as 1 to ${CHAT_COUNT_LIMIT} non-empty strings of at most ${ID_LIMIT} characters.`;

/** The listed chats, `undefined` when none are named, or the message refusing them. */
function parseChatIds({ chatId, chatIds }: CloseBody): { readonly ids?: readonly string[]; readonly refusal?: string } {
  if (chatIds === undefined) {
    if (chatId === undefined) return {};
    return isId(chatId) ? { ids: [chatId] } : { refusal: ONE_CHAT };
  }
  if (chatId !== undefined || !Array.isArray(chatIds)) return { refusal: MANY_CHATS };
  const fits = chatIds.length > 0 && chatIds.length <= CHAT_COUNT_LIMIT && chatIds.every(isId);
  return fits ? { ids: chatIds as string[] } : { refusal: MANY_CHATS };
}

/** Why the person/everyone part of the body is unusable, if it is. */
function targetRefusal({ principalId, everyone }: CloseBody, ids: readonly string[] | undefined): string | undefined {
  if (principalId !== undefined && !isId(principalId)) return `"principalId" must be a non-empty string of at most ${ID_LIMIT} characters.`;
  if (everyone === undefined) return ids || principalId !== undefined ? undefined : ONE_CHAT;
  const alone = everyone === true && !ids && principalId === undefined;
  return alone ? undefined : 'Send "everyone": true on its own, without chats or a person.';
}

function parseClose(body: CloseBody) {
  const { ids, refusal } = parseChatIds(body);
  const refused = refusal ?? targetRefusal(body, ids);
  if (refused) return invalid(refused);
  const { principalId, everyone, idleOnly } = body;
  if (idleOnly !== undefined && typeof idleOnly !== 'boolean') return invalid('"idleOnly" must be true or false when it is sent.');
  const request: CloseLiveChatRequest = { ...(ids ? { chatIds: ids } : {}), ...(typeof principalId === 'string' ? { principalId } : {}),
    ...(everyone ? { everyone: true } : {}), idleOnly: idleOnly === true };
  return ok({ value: request });
}

/** One executor close per target; the principal is left out only for an authorized "everyone". */
function closeTargets(input: CloseLiveChatRequest, caller: string) {
  const scope = { ...(input.everyone ? {} : { principalId: input.principalId ?? caller }), ...(input.idleOnly ? { idleOnly: true } : {}) };
  return input.chatIds ? input.chatIds.map(chatId => ({ chatId, ...scope })) : [scope];
}

/**
 * Close one chat's live agent process, for example when its tab closes or its tool access is lowered.
 * The chat's peer address stays held while the chat sleeps; the next owner message wakes it again.
 * Several chats, one person's or everyone's can be closed the same way.
 * Body, one of: `{ chatId }`, `{ chatIds }`, `{ principalId }` (all of one person's chats) or
 * `{ everyone: true }`, each with optional `idleOnly`, which leaves a chat that is answering alone.
 * Chats are the caller's own unless `principalId` names another person, which like `everyone` needs
 * `deps.canCloseOthers`. Answers `{ closed: false }` when the host has no live chats.
 * @complexity O(n) executor closes for n chat ids. @overallScore 100
 * @example mountJsonRoute({ app, spec: defineCloseLiveChatRoute({ path: '/api/chat-session/close' }), deps: req => ({ principalId: req.user.id, closeLiveChats: executor.closeLiveChats }) })
 */
export function defineCloseLiveChatRoute({ path }: { path: string }): JsonRouteSpec<CloseLiveChatRequest, CloseLiveChatResult, CloseLiveChatDeps> {
  return defineJsonRoute<CloseLiveChatRequest, CloseLiveChatResult, CloseLiveChatDeps>({
    method: 'post', path,
    parse: raw => parseClose((raw.body ?? {}) as CloseBody),
    handle: async ({ input, deps }) => {
      const { closeLiveChats, canCloseOthers, principalId } = deps;
      const others = input.everyone || (input.principalId !== undefined && input.principalId !== principalId);
      if (others && !await canCloseOthers?.(input.everyone ? {} : { principalId: input.principalId! })) {
        return err({ error: { code: 'FORBIDDEN', message: 'You can only close your own chats. (LIVE_CHAT_CLOSE_FORBIDDEN)' } });
      }
      if (!closeLiveChats) return ok({ value: { closed: false } });
      await Promise.all(closeTargets(input, principalId).map(target => closeLiveChats(target)));
      return ok({ value: { closed: true } });
    },
  }, { requireSameOrigin: true, maxBodyBytes: 32_768 });
}
