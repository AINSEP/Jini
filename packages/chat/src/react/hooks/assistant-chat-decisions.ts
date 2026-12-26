import type { ChatMessage } from "../../core/messages.js";
import type { LastConversationStore } from "./last-conversation-store.js";
import { messageWriteKey } from "../../core/assistant-client/messages.js";
import type { AssistantConversation } from "../../core/assistant-client/messages.js";
import type { SaveOutcome } from "./assistant-chats-contracts.js";

/**
 * Decides what a settled batch of message-save outcomes means for `flush`'s bookkeeping: which
 * write keys (`messageWriteKey`) should be released back to `written` for a future delta to retry, and whether a
 * fresh conversation-list read is warranted. Pulled out of `flush`'s `Promise.all(...).then(...)`
 * continuation (2026-08-06, complexity pass) so this decision is directly assertable with a plain
 * array of outcomes — no port, no timers, no React state.
 *
 * `shouldRefresh` composes the original `if (some saved) … else if (isConversationStillActive &&
 * some missing) …` as one OR: the "saved" branch fires unconditionally, so ORing it with the
 * "missing" branch (itself gated on `isConversationStillActive`) reproduces the original
 * if/else-if exactly — the else-if only ever mattered when the first condition was already false.
 *
 * @param isConversationStillActive - `activeIdRef.current === conversationId` at the moment the
 *   batch settled — a `"missing"` outcome only warrants a refresh while the pane this write
 *   belonged to is still the one on screen; see `flush`'s own call site for why.
 */
export function summarizeFlushOutcomes(
  results: readonly { message: ChatMessage; outcome: SaveOutcome }[],
  isConversationStillActive: boolean,
): { idsToRelease: string[]; shouldRefresh: boolean } {
  const idsToRelease = results
    .filter((result) => result.outcome === "exhausted" || result.outcome === "missing")
    .map((result) => messageWriteKey({ message: result.message }, {}));
  const shouldRefresh =
    results.some((result) => result.outcome === "saved") ||
    (isConversationStillActive && results.some((result) => result.outcome === "missing"));
  return { idsToRelease, shouldRefresh };
}

/**
 * What the mount-time list read says about the conversation this browser last had open.
 *
 * - `"restore"` — it is still in this caller's list: land on it.
 * - `"forget"` — the list loaded and it is not there (deleted, or not this caller's): clear the
 *   remembered id so the next load does not keep chasing it, and stay on today's empty new chat.
 * - `"keep"` — nothing was remembered, or the list itself failed. A failed read says nothing
 *   about whether the conversation still exists, so a network blip must not erase the memory.
 *
 * @complexity Time O(n) in the number of listed conversations; space O(1).
 */
export function resolveRememberedConversation(
  { remembered, conversations, listFailed }: {
    remembered: string | null;
    conversations: readonly AssistantConversation[];
    listFailed: boolean;
  },
): "restore" | "forget" | "keep" {
  if (remembered === null || listFailed) return "keep";
  return conversations.some((conversation) => conversation.id === remembered) ? "restore" : "forget";
}

/**
 * Clears `store` only while it still holds `remembered`. A chat the operator opened while the list
 * read was in flight has already been written over it, and must not be forgotten in its place.
 * @complexity Time/space: O(1).
 */
export function forgetRemembered(store: LastConversationStore, remembered: string | null): void {
  if (store.read() === remembered) store.clear();
}
