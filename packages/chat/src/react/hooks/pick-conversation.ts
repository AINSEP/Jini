import type { AssistantConversation } from "../../core/assistant-client/messages.js";

/** Chooses the chat to open when none is remembered; `null` stays on an empty new chat. */
export type PickConversation = (
  required: { conversations: readonly AssistantConversation[] },
  optional?: Record<string, never>,
) => string | null;

/**
 * The most recently updated conversation that is not busy. The list carries no run state, so a host
 * that tracks it passes `isBusy`; without it every conversation counts as idle.
 *
 * @example useAssistantChats({ port }, { pickConversation: pickNewestIdleConversation })
 * @complexity Time O(n) in the number of conversations; space O(1).
 */
export function pickNewestIdleConversation(
  { conversations }: { conversations: readonly AssistantConversation[] },
  { isBusy }: { isBusy?: (required: { id: string }) => boolean } = {},
): string | null {
  let newest: AssistantConversation | null = null;
  for (const conversation of conversations) {
    if (isBusy?.({ id: conversation.id })) continue;
    if (!newest || conversation.updatedAt > newest.updatedAt) newest = conversation;
  }
  return newest?.id ?? null;
}
