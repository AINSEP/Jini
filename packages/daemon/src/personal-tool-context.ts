import type { PersonalToolContext } from '@jini-ai/core';

/** The chat turn a personal tool call belongs to, in the executor's own terms. */
export interface PersonalToolTurn { readonly chatId: string; readonly principalId: string; readonly turnId: string }

/** The approval port names the chat a conversation; the executor kernel does not, so the names meet here. */
export function personalToolContext(
  { turn, signal }: { turn: PersonalToolTurn; signal: AbortSignal },
  optional: Pick<PersonalToolContext, 'preapproved'> = {},
): PersonalToolContext {
  return { conversationId: turn.chatId, principalId: turn.principalId, turnId: turn.turnId, signal, ...optional };
}
