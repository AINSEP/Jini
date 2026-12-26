import { messageWriteKey } from "../../core/assistant-client/messages.js";
import type { ChatMessage } from "../../core/messages.js";
import type { AssistantChatsClientPorts, AssistantChatsPort, AttemptResult, SaveOutcome } from "./assistant-chats-contracts.js";

/**
 * @file Owns the admin assistant's conversation state: which chat is open, what is in it, and what
 * has already been written.
 *
 * `ChatPane` is deliberately left as the uncontrolled component it already is — it takes
 * `initialMessages` and a `conversationId` and manages the live transcript itself. This hook only
 * supplies those two props and listens to `onMessagesChange`, which is why switching conversations
 * remounts the pane via its `key` rather than trying to push new messages into a running one.
 */
/**
 * Backoff before each re-attempt of a failed message write — three retries over ~13s.
 *
 * The gap this closes: `flush` used to un-mark a failed message so it could be retried, and then
 * nothing ever retried it. Retrying is driven by `onMessagesChange`, which fires on deltas — and
 * the message most likely to fail is the *final* assistant reply, after which no further delta
 * arrives. A single transient 503 on that write plus a reload and the reply is gone from durable
 * history while still sitting on screen, which is the worst shape this failure can take: the user
 * has every reason to believe it was saved.
 *
 * Short and bounded on purpose. This is a foreground write for a transcript the user is looking
 * at, not a background job; if the server is still refusing after ~13s the honest outcome is to
 * stop and leave the id un-marked for a later delta, not to queue writes indefinitely.
 */
const SAVE_RETRY_DELAYS_MS = [1_000, 3_000, 9_000] as const;

/**
 * Whether a failed write is worth attempting again.
 *
 * A rejected `fetch` carries no status at all — offline, DNS, connection reset, the server
 * restarting mid-request — and is exactly the case retrying exists for. A response we actually
 * received is retryable when the server said "not now" (429, any 5xx) or "not there yet" (404).
 *
 * **404 belongs here, and leaving it out was a real bug.** It was excluded from `isPermanent` on
 * the correct reasoning that a 404 is reachable from a benign race — but it then matched neither
 * predicate, so `saveWithRetry` returned `"exhausted"` on the FIRST failure with no backoff at all,
 * `flush` un-marked it, and the next delta re-sent it immediately. That is the retry storm the
 * classification exists to prevent, just running at delta cadence instead of in a tight loop.
 * Treated as transient it consumes the bounded ladder and is only un-marked once, after ~13s.
 */
function isTransient(ports: AssistantChatsClientPorts, error: unknown): boolean {
  const status = ports.statusOf({ error }, {});
  if (status !== undefined) {
    return status === 404 || status === 429 || status >= 500;
  }
  return true;
}

/**
 * Whether a failure means "this write can never succeed", which is a stronger and far more
 * dangerous claim than "this attempt failed" — a message classified permanent is kept marked as
 * written, so it is never retried and never persisted.
 *
 * Deliberately narrower than "not transient", and **404 is the exclusion that matters**. A 404 here
 * means the conversation was not found *for this caller*, which is genuinely reachable from a race
 * rather than from a malformed request: delete a conversation while a write is in flight and the
 * write 404s for a message that was perfectly valid. Treating that as permanent turns a lost race
 * into permanently lost data. Left retryable, it gets one more attempt from a later delta, and if
 * the conversation really is gone the pane has already switched away so no further delta names it.
 *
 * What remains permanent is the class that says the request itself is wrong — 400, 403, 422 — where
 * re-sending identical bytes is guaranteed to fail and retrying only produces a request storm.
 */
function isPermanent(ports: AssistantChatsClientPorts, error: unknown): boolean {
  const status = ports.statusOf({ error }, {});
  if (status === undefined) return false;
  return status >= 400 && status < 500 && status !== 404 && status !== 429;
}

/** The give-up classification for a transient failure that has run out of retries (out of attempts,
 *  or torn down mid-backoff) — a 404 specifically gets `"missing"` rather than `"exhausted"`; see
 *  `SaveOutcome`'s own doc for why that distinction is worth reporting separately. A top-level
 *  function rather than a closure inside {@link attemptSave} so its own `instanceof`/`&&` check is
 *  scored in its own (near-zero) scope instead of adding to that function's. */
function giveUpOutcome(ports: AssistantChatsClientPorts, error: unknown): SaveOutcome {
  return ports.statusOf({ error }, {}) === 404 ? "missing" : "exhausted";
}

/**
 * Classifies one write failure and decides this attempt's outcome — the body of `attemptSave`'s
 * `catch` block, pulled out as its own function (2026-08-06, complexity pass, sixth pass) so its
 * four decisions are scored at nesting depth 0 instead of one level deep inside a `catch`. Cognitive
 * complexity charges extra for every structure nested inside another; a `catch` block is itself one
 * level of nesting, and every `if` these decisions need was paying that penalty on top of its own
 * cost. Moving the whole block to a sibling function resets the depth without changing which
 * decision runs when — `attemptSave`'s `catch` still runs synchronously into this on every failure.
 *
 * Each of the five outcomes {@link SaveOutcome}'s own doc names stays individually reachable and
 * individually distinguishable here, unchanged from the inline version: the one-line `"permanent"`
 * return, the one-line plain `"exhausted"` return, and the two give-up sites (out of attempts vs.
 * torn down mid-backoff) sharing {@link giveUpOutcome}'s classification. `"saved"` is handled in
 * `attemptSave`'s own `try` block, never reaching here.
 *
 * @param isDisposed checked before and after the sleep — an unmounted dock must not still be
 *   writing minutes later.
 */
async function handleSaveFailure(ports: AssistantChatsClientPorts,
  error: unknown,
  conversationId: string,
  message: ChatMessage,
  attempt: number,
  isDisposed: () => boolean,
): Promise<AttemptResult> {
  if (isPermanent(ports, error)) {
    // The one outcome that discards a message the user can still see on screen, so it does not get
    // to be silent. There is no error surface in the dock to route this to yet; a console error is
    // the honest minimum, and is what makes the drop findable rather than mysterious.
    ports.reportPermanent({
      conversationId,
      messageId: message.id,
      error,
    }, {});
    return { done: true, outcome: "permanent" };
  }
  if (!isTransient(ports, error)) return { done: true, outcome: "exhausted" };
  const delay = SAVE_RETRY_DELAYS_MS[attempt];
  // Out of attempts, or torn down mid-backoff. Both are "might work later", not "never will" — but
  // a ladder spent entirely on 404s says something more specific, so report that.
  if (delay === undefined || isDisposed()) return { done: true, outcome: giveUpOutcome(ports, error) };
  await ports.sleep({ delayMs: delay }, {});
  if (isDisposed()) return { done: true, outcome: giveUpOutcome(ports, error) };
  return { done: false };
}

/**
 * One attempt at writing `message`: the try/catch body `saveWithRetry`'s loop used to hold inline,
 * pulled out (2026-08-06, complexity pass, fifth pass — an earlier pass at this same function left
 * it as a documented exemption; this extraction disproves that exemption, see below) as its own
 * async function so the loop itself only has to ask "is this attempt done, and with what?". The
 * failure-classification decisions themselves live in {@link handleSaveFailure}.
 *
 * @param isDisposed checked before and after the sleep — an unmounted dock must not still be
 *   writing minutes later. Never rejects, so `saveWithRetry`'s loop can await it unconditionally.
 */
async function attemptSave(ports: AssistantChatsClientPorts,
  port: AssistantChatsPort,
  conversationId: string,
  message: ChatMessage,
  attempt: number,
  isDisposed: () => boolean,
  onError?: (error: unknown) => void,
): Promise<AttemptResult> {
  try {
    await port.saveMessage({ conversationId, message }, {});
    return { done: true, outcome: "saved" };
  } catch (error) {
    onError?.(error);
    return handleSaveFailure(ports, error, conversationId, message, attempt, isDisposed);
  }
}

/**
 * Writes one message, re-attempting transient failures on {@link SAVE_RETRY_DELAYS_MS} via
 * {@link attemptSave}.
 *
 * Never rejects, so a caller can treat the result as data rather than wrapping every call.
 *
 * A `do…while` on the attempt's own verdict rather than `for (;;)` with an inner `return`: the
 * unconditional loop had an exit path no input could ever reach (it only ever left by `return`),
 * while this loop exits exactly when an attempt is done. Termination is unchanged — every
 * attempt past the end of the delay ladder is done.
 */
async function saveWithRetry(ports: AssistantChatsClientPorts,
  port: AssistantChatsPort,
  conversationId: string,
  message: ChatMessage,
  isDisposed: () => boolean,
  onError?: (error: unknown) => void,
): Promise<SaveOutcome> {
  let attempt = 0;
  let result: AttemptResult;
  do {
    result = await attemptSave(ports, port, conversationId, message, attempt, isDisposed, onError);
    attempt += 1;
  } while (!result.done);
  return result.outcome;
}

export type SaveWithRetry = (port: AssistantChatsPort, conversationId: string, message: ChatMessage, isDisposed: () => boolean, onError?: (error: unknown) => void) => Promise<SaveOutcome>;
type SaveAttempts = {
  giveUpOutcome: (error: unknown) => SaveOutcome;
  handleSaveFailure: (error: unknown, conversationId: string, message: ChatMessage, attempt: number, isDisposed: () => boolean) => Promise<AttemptResult>;
  attemptSave: (port: AssistantChatsPort, conversationId: string, message: ChatMessage, attempt: number, isDisposed: () => boolean) => Promise<AttemptResult>;
  saveWithRetry: SaveWithRetry;
};

export function createAssistantSaveAttempts({ ports }: { ports: AssistantChatsClientPorts }): SaveAttempts {
  return {
    giveUpOutcome: (error) => giveUpOutcome(ports, error),
    handleSaveFailure: (error, conversationId, message, attempt, isDisposed) =>
      handleSaveFailure(ports, error, conversationId, message, attempt, isDisposed),
    attemptSave: (port, conversationId, message, attempt, isDisposed) =>
      attemptSave(ports, port, conversationId, message, attempt, isDisposed),
    saveWithRetry: (port, conversationId, message, isDisposed, onError) => saveWithRetry(ports, port, conversationId, message, isDisposed, onError),
  };
}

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
