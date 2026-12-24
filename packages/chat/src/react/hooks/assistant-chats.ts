import { createChatLocalId } from '../features/chat-pane/hooks/chat-pane-local-id.js';
import { describeOpeningLoadFailure, restoreOpeningDraft } from './opening-composer-draft.js';
import { useBackgroundRunFinish } from './background-run-finish.js';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { ChatMessage } from "../../core/messages.js";
import type { LastConversationStore } from "./last-conversation-store.js";
import type { PickConversation } from "./pick-conversation.js";
import { activeRunStub, messageWriteKey, persistableMessages } from "../../core/assistant-client/messages.js";
import type { AssistantConversation } from "../../core/assistant-client/messages.js";
import type { AssistantChatsPort, AssistantChatsClientPorts, AssistantChatsClient, UseAssistantChats, SaveOutcome, MessageSaveResult, UseAssistantChatsOptions } from "./assistant-chats-contracts.js";
import { useForkFromMessage } from "./fork-from-message.js";
import { createChatQueueMemory } from "../features/chat-pane/hooks/queue-memory.js";
import { createAssistantSaveAttempts, type SaveWithRetry } from './assistant-chat-save-attempts.js';

const logger = createConsoleLogger({ prefix: "chat" });

/** Bind effects once; the returned hook captures its conversation port at mount.
 * Existing race guards and retry ordering remain in the composed conversation hooks. */
export function createAssistantChatsClient({ ports }: { ports: AssistantChatsClientPorts }, _options: Record<string, never> = {}): AssistantChatsClient {
  const attempts = createAssistantSaveAttempts({ ports });
  return {
    giveUpOutcome: ({ error }: { error: unknown }, _options: Record<string, never> = {}) => attempts.giveUpOutcome(error),
    handleSaveFailure: ({ error, conversationId, message, attempt, isDisposed }: { error: unknown; conversationId: string; message: ChatMessage; attempt: number; isDisposed: () => boolean }, _options: Record<string, never> = {}) => attempts.handleSaveFailure(error, conversationId, message, attempt, isDisposed),
    attemptSave: ({ port, conversationId, message, attempt, isDisposed }: { port: AssistantChatsPort; conversationId: string; message: ChatMessage; attempt: number; isDisposed: () => boolean }, _options: Record<string, never> = {}) => attempts.attemptSave(port, conversationId, message, attempt, isDisposed),
    summarizeFlushOutcomes: ({ results, isConversationStillActive }: { results: Parameters<typeof summarizeFlushOutcomes>[0]; isConversationStillActive: boolean }, _options: Record<string, never> = {}) => summarizeFlushOutcomes(results, isConversationStillActive),
    resolveRememberedConversation: (required: Parameters<typeof resolveRememberedConversation>[0], _options: Record<string, never> = {}) => resolveRememberedConversation(required),
    useAssistantChats: ({ port }: { port: AssistantChatsPort }, options: UseAssistantChatsOptions = {}) => useAssistantChats({ port, ports, saveWithRetry: attempts.saveWithRetry }, options),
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
function summarizeFlushOutcomes(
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
function resolveRememberedConversation(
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
function forgetRemembered(store: LastConversationStore, remembered: string | null): void {
  if (store.read() === remembered) store.clear();
}




  /**
   * @param port every call this hook makes off its own island. Injected rather than imported so a
   *   test can describe conversation state and write failures directly — see
   *   `createFakeAssistantChatsPort`. Referential stability is NOT required; see `portRef`.
   *
   * @complexityExemption (2026-08-06, complexity pass, second pass; bar raised to ≤9/≤9 same day,
   * exemption reconfirmed against the new bar) **Score: this hook's own lexical scope is 1
   * cyclomatic / ~0 cognitive under ESLint — every closure inside it is independently ≤9/≤9 too
   * (`select`'s inner `commit` is 2/1, `remove` is 6/3, `rename` is 4/2, `flush` is 4/2,
   * `ensureConversationId` is 3/1 — remeasured 2026-09-09, when adoption moved out of
   * `onMessagesChange` into `ensureConversationId`; see this file's own before/after table in the
   * session report for the original figures. `onMessagesChange` itself grew again on 2026-09-11 — the
   * reattach investigation's active-run stub write, `persistRunStub` — and is no longer independently
   * re-measured by hand here; `development/scripts/check-admin-complexity-drift.ts` is the actual gate
   * and reported zero new violations in this file after that change, which is the claim worth trusting
   * over a hand-counted number that will drift out of date again the next time this function changes).
   * What
   * is exempted here is a DIFFERENT, unmeasurable-by-me number: the dispatch brief's owner-tool score
   * of 19/24, which rolls every nested closure's branches into the hook's total. Bar: ≤9/≤9 on
   * whichever view is scored — ESLint's view already clears it; the owner-tool aggregate does not,
   * and I have no local tool that reproduces that aggregate to re-measure against the new bar.** This pass
   * already pulled every closure that could become a genuinely top-level PURE function out of hook
   * bodies across this scope (`saveWithRetry`, `summarizeFlushOutcomes`, `consumeByokStream`,
   * `buildLocalCliContextRef`, `loadExecutionConfig`'s ledger mappers, `upsertMessage`) — each of
   * those needed 0–2 plain parameters. `select`/`create`/`remove`/`rename`/`flush`/
   * `ensureConversationId`/`onMessagesChange` below do not fit that shape: each reads and writes between 3 and 9 of this
   * hook's own refs (`portRef`, `activeIdRef`, `writtenRef`, `switchSeqRef`, `adoptingRef`,
   * `adoptionGenRef`, `paneNonceRef`, `disposedRef`, `conversationsRef`, `listSeqRef`,
   * `pendingRenamesRef`, `renameVersionRef`) AND calls several of this hook's OTHER closures
   * (`resetAdoption`, `commitActiveId`, `refresh`, `select` itself), so extracting any one of them to
   * a top-level function means threading the rest through as an ad-hoc context parameter — turning a
   * compiler-checked lexical capture into a runtime object every call site has to assemble correctly
   * by hand. That is not a smaller change than what this pass already made elsewhere; it is a
   * different, far riskier one: every one of the ~12 numbered race conditions documented inline in
   * this file (see `portRef`'s, `commitActiveId`'s, `select`'s, and `remove`'s own doc comments) was
   * fixed by controlling EXACTLY when a specific ref is read relative to a specific React commit, and
   * the fix is stated in terms of "this closure, at this point in its own body" — re-deriving each of
   * those orderings through a threaded-params version, under this pass's own time budget, is how a
   * metric improves and one of those bugs quietly comes back. `use-settings-slice.hooks.ts`'s own
   * history is the cited precedent (brief §9): a previous attempt at exactly this kind of extraction
   * left that file's total unchanged (25 → 25). Declined for this pass; flagged to the coordinator
   * rather than attempted under time pressure. See this session's report for the full reasoning.
   */
function useAssistantChatState(
  port: AssistantChatsPort,
    { lastConversation }: {
      /**
       * Where this browser remembers the conversation the operator was last on, so a reload (or
       * leaving and coming back) reopens it instead of an empty new chat. Every `activeId` commit
       * writes it; the mount-time list read restores it — see {@link resolveRememberedConversation}.
       * Omitted, a reload opens an empty new chat as before. Captured once at mount, like `port`.
       */
      lastConversation?: LastConversationStore;
    } = {},
  ) {
  /**
   * The port, read through a ref so its identity is not a dependency of anything.
   *
   * The obvious alternative — listing `port` in each `useCallback` below — makes referential
   * stability a load-bearing, unenforceable contract on every caller. It is unenforceable because
   * the natural way to write the injection is the broken one:
   * `useChats={() => useAssistantChats(createFakeAssistantChatsPort())}` builds a new port per
   * render, so `refresh` changes identity, its effect re-runs, `setConversations` re-renders, and
   * it spins forever. Documenting "must be stable" only converts that into a trap with a footnote.
   *
   * A ref removes the contract instead of restating it: reads always see the latest port, and no
   * callback identity depends on it. Nothing here wants to *react* to a port swap — a new port does
   * not mean new conversation state — so there is no behaviour to lose.
   *
   * Captured ONCE at mount and never written again — not during render, and not in an effect.
   *
   * Both of the obvious spellings leak. A render-phase `portRef.current = port` publishes a value
   * from a render React may still discard (a `startTransition`, a suspended tree), so an event from
   * the still-committed old tree calls through a port that never committed. Moving it to an effect
   * fixes that and opens a different hole: React runs a CHILD's effects before its parent's in the
   * same commit, and `ChatPane` is a child of this hook's caller — so a delta forwarded from
   * `ChatPane`'s own effect, in the commit where `port` changed, reaches `flush` before this hook's
   * sync effect has run and reads the OUTGOING port. `useLayoutEffect` does not help: layout effects
   * are also child-first. The two spellings trade one gap for the other.
   *
   * So do not track the swap at all. Nothing here wants to react to one — a new port does not mean
   * new conversation state — and "permanently fixed at mount" is an honest contract where
   * "eventually consistent, with a window" is a latent bug. A caller that genuinely needs a
   * different backend should remount (key the calling component on whatever identifies it) rather
   * than swap the prop under a live instance.
   */
  const portRef = useRef(port);
  /** Captured once at mount for the same reason as {@link portRef}: a new store is a new identity,
   *  which means a remount, never a swap under a live instance. */
  const lastConversationRef = useRef(lastConversation);

  const [conversations, setConversations] = useState<AssistantConversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [paneKey, setPaneKey] = useState("new");
  const [initialMessages, setInitialMessages] = useState<ChatMessage[]>([]);
  /**
   * Write keys (message id plus run id, see `messageWriteKey`) already written, keyed by conversation.
   *
   * Without this, every `onMessagesChange` would re-`PUT` the entire settled transcript — the
   * callback fires on each delta, and the settled prefix only grows. Keyed by conversation so
   * switching away and back does not resurrect stale ids.
   */
  const writtenRef = useRef<Map<string, Set<string>>>(new Map());
  /** Dedup keys include scheduled writes; dispatch must await their actual completion. */
  const messagePendingRef = useRef<Map<string, Map<string, Promise<MessageSaveResult>>>>(new Map());
  /**
   * Write keys (message id plus run id) whose active-run stub has already been written, keyed by conversation — see
   * {@link persistRunStub}'s own doc.
   *
   * Deliberately a SEPARATE map from {@link writtenRef}, not a shared one. `writtenRef` means "this
   * exact settled payload is durable (or a write for it is in flight)"; this one means only "the
   * early, non-terminal capture of this id's runId already went out". Sharing one set would make the
   * stub write (empty/partial content, `runStatus: 'queued'`/`'running'`) permanently satisfy
   * `flush`'s own dedup check for that id — the real terminal write, with the actual reply, would
   * then never go out at all.
   */
  const runStubWrittenRef = useRef<Map<string, Set<string>>>(new Map());
  /** Terminal writes wait for their earlier stub, so a slow stub cannot overwrite the answer. */
  const runStubPendingRef = useRef<Map<string, Map<string, Promise<void>>>>(new Map());
  const activeIdRef = useRef<string | null>(null);
  /**
   * Monotonic token identifying the most recent switch intent.
   *
   * `activeId` cannot serve as the staleness guard any more, because `select` now resolves the
   * transcript *before* publishing the id (see below) — at the moment a load returns, `activeId`
   * still names the previous conversation. Every switch-initiating path bumps this and then
   * verifies it is still the newest before committing.
   */
  const switchSeqRef = useRef(0);
  /** In-flight lazy conversation creation, so concurrent deltas adopt one conversation, not many. */
  const adoptingRef = useRef<Promise<string | null> | null>(null);
  /**
   * Bumped by {@link resetAdoption}. Adoptions and pane callbacks capture it before publishing.
   *
   * `switchSeqRef` cannot do this job, and the version that tried was wrong in a way only a
   * specific ordering exposes: `select(B)` bumps the switch token *at call time*, so an
   * `onMessagesChange` arriving from the outgoing pane a moment later reads the ALREADY-bumped
   * value. B's load then commits (its own token still current), and the adoption resolves with a
   * token that still matches — so it published `activeId = A` while `paneKey` and `initialMessages`
   * were B's. The pane showed B's transcript and wrote it into A. Clearing `adoptingRef` in that
   * commit does not help either: it drops the reference, not the promise that is already running.
   *
   * So invalidation gets its own counter, bumped by the one function whose entire job is "this
   * adoption no longer belongs to anything".
   */
  const adoptionGenRef = useRef(0);
  /**
   * Makes each "fresh pane" key distinct.
   *
   * Resetting to a constant `"new"` is not enough: a pane that lazily adopted a conversation still
   * has `paneKey === "new"`, so deleting that conversation would set the key to the value it already
   * has, skip the remount, and leave the deleted chat's transcript sitting on screen.
   */
  const paneNonceRef = useRef(0);
  /** Stops a sleeping write retry from firing against a dock that is no longer mounted. */
  const disposedRef = useRef(false);

  useEffect(() => {
    // Reset on mount rather than only setting on unmount. StrictMode runs mount → unmount → mount
    // in development, so a cleanup-only version would latch `true` on the throwaway first pass and
    // leave every retry disabled for the real one — a bug that exists only in dev, which is the
    // worst place for it to hide.
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
    };
  }, []);

  /**
   * Discards any lazy adoption belonging to a pane that is about to be replaced.
   *
   * `adoptingRef` is scoped to exactly one pane — it names the conversation *that* pane adopted —
   * and every path that re-keys the pane has to clear it. The path that did not was a real fault:
   * delete your only conversation and `activeId` returns to `null`, which routes the next message
   * down the lazy-adoption branch, where `??=` found the previous pane's already-resolved promise
   * still naming the conversation that had just been deleted. The messages were `PUT` at a row that
   * no longer existed (404, silently), `activeId` was never set again, and no new conversation was
   * ever created — so the dock persisted nothing at all for the rest of the session. That is the
   * same user-visible symptom lazy adoption was introduced to fix, reachable by a different route.
   */
  /**
   * Sets `activeId` and its mirror ref together. Nothing may call `setActiveId` directly.
   *
   * The ref exists because `onMessagesChange` and `remove` have to know where writes go *now*, not
   * as of the render they closed over. It used to be kept current by a render-phase
   * `activeIdRef.current = activeId`, which is the same hazard the `portRef` comment above rejects:
   * a render React later discards has already published its id, and a delta from the still-
   * committed tree then routes a message into a conversation that was never actually selected.
   *
   * An effect is the usual remedy and is wrong here too — child effects run before parent effects,
   * so `ChatPane` can forward a delta before the sync effect runs, and the ref lags by a commit at
   * the exact moment it is being read. Writing both together at the point of decision avoids both:
   * every call site below is an event handler or a promise continuation, never a render, so the ref
   * is published only when the change is real and is never behind the state.
   */
  const commitActiveId = useCallback((id: string | null) => {
    activeIdRef.current = id;
    setActiveId(id);
    // The single point every active-conversation change passes through — select, create, lazy
    // adoption, and delete's landing — so the remembered id can never lag what is on screen.
    if (id === null) lastConversationRef.current?.clear();
    else lastConversationRef.current?.write(id);
  }, []);

  const resetAdoption = useCallback(() => {
    adoptingRef.current = null;
    // The half that actually stops an already-running adoption from publishing — see
    // `adoptionGenRef`. Dropping the reference alone only prevents *reuse*.
    adoptionGenRef.current += 1;
  }, []);
  return {
    portRef, lastConversationRef, conversations, setConversations, activeId, paneKey, initialMessages,
    writtenRef, messagePendingRef, runStubWrittenRef, runStubPendingRef, activeIdRef, switchSeqRef,
    adoptingRef, adoptionGenRef, paneNonceRef, disposedRef, setInitialMessages, setPaneKey,
    commitActiveId, resetAdoption,
  };
}

type ChatState = ReturnType<typeof useAssistantChatState>;
type ChatList = ReturnType<typeof useAssistantChatList>;

function useAssistantChatList({ conversations, setConversations, portRef }: Pick<ChatState, "conversations" | "setConversations" | "portRef">) {
  /**
   * Bumped by every local mutation of the conversation list, so an older server snapshot cannot
   * overwrite it.
   *
   * The race without it: the mount `refresh()` is in flight and will resolve to `[]`. Before it
   * lands, the user creates (or lazily adopts) conversation A, which is inserted optimistically.
   * The stale response then arrives and replaces the list with `[]` — `activeId` still points at A,
   * but the switcher no longer lists it and the header falls back to the default title, so a real
   * conversation is invisible until some later write happens to refresh again.
   */
  const listSeqRef = useRef(0);
  /**
   * Titles whose PATCH is still in flight, by conversation id, each tagged with the rename that
   * queued it. Applied over every list read until that rename settles — see `refresh`.
   *
   * The version tag is what lets a settling rename clear only its OWN entry. A plain `delete(id)`
   * would drop a second, newer rename of the same conversation that queued while the first was in
   * flight, reopening the exact window this exists to close.
   */
  const pendingRenamesRef = useRef<Map<string, { version: number; title: string }>>(new Map());
  const renameVersionRef = useRef(0);
  /**
   * Mirrors the last `conversations` state this hook actually committed.
   *
   * The one consumer is `remove()`'s fallback, for exactly the case its own `refresh()` comes back
   * stale (a faster, concurrent mutation resolved first and is already reflected in state). Reading
   * `conversations` itself is not an option: the closure `remove` was built from can be arbitrarily
   * many renders behind by the time its `await`s resolve, and adding it as a dependency would just
   * reintroduce the identity churn `portRef`/`activeIdRef` exist to avoid.
   *
   * A plain `useEffect` is the right tool here, unlike for `portRef`/`activeIdRef` above: those had
   * to be current for a delta `ChatPane` — a CHILD — forwards inside the very commit that changed
   * them, and child effects run before parent effects, so an effect always lagged by exactly the
   * commit that mattered. `remove()`'s fallback is read from inside an already-`await`ed
   * continuation, at least one microtask after any mutation that would have updated it — well after
   * this hook's own effects for that commit have flushed. There is no same-commit reader to race.
   */
  const conversationsRef = useRef<AssistantConversation[]>([]);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  /**
   * Re-reads the list, and reports whether the snapshot was still current when it arrived.
   *
   * The `fresh` flag is not decoration. An earlier version returned the list unconditionally with a
   * comment claiming `remove` needed the server's view regardless — which handed `remove` exactly
   * the snapshot this function had just decided was too stale to render: conversation A is active,
   * `remove(A)` starts a list read whose response still contains C, C is deleted meanwhile and a
   * newer refresh completes, then A's older response arrives, is correctly refused by
   * `setConversations`, and is still handed back. `remove` routes to C, so `activeId` lands on a
   * conversation that no longer exists and every subsequent message is written at a dead row.
   */
  const refresh = useCallback(async () => {
    listSeqRef.current += 1;
    const seq = listSeqRef.current;
    // `null` marks a failed read, so the mount-time restore can tell "not listed" from "no list".
    const read = await portRef.current.listConversations({}, {}).catch(() => null);
    const listed = read ?? [];
    /*
     * A rename whose PATCH has not settled wins over whatever the server just said.
     *
     * `markListMutated` cannot cover this, and assuming it did was the bug: that counter answers
     * "did a response from BEFORE my write land after it?", and says nothing about a read that
     * STARTS after the optimistic update but reaches a server which has not applied the PATCH yet.
     * Such a read is legitimately `fresh`, so it wrote the old title straight over the new one —
     * rename a conversation, let any unrelated activity trigger a refresh (a message save completing
     * elsewhere is enough), and the title visibly reverted until the rename's own trailing refresh
     * corrected it.
     */
    const pending = pendingRenamesRef.current;
    const conversations =
      pending.size === 0
        ? listed
        : listed.map((conversation) => {
            const rename = pending.get(conversation.id);
            return rename
              ? { ...conversation, title: rename.title, titleSource: "manual" as const }
              : conversation;
          });
    const fresh = listSeqRef.current === seq;
    // Not written to state when superseded: a local insert that landed while this was in flight is
    // strictly newer than this snapshot.
    if (fresh) setConversations(conversations);
    return { conversations, fresh, failed: read === null };
  }, [portRef, setConversations]);

  /** Records a local list mutation, invalidating any `refresh` already in flight. */
  const markListMutated = useCallback(() => {
    listSeqRef.current += 1;
  }, []);
  return { refresh, markListMutated, pendingRenamesRef, renameVersionRef, conversationsRef };
}

function useAssistantChatSelection({ lastConversationRef, activeIdRef, adoptingRef, switchSeqRef, writtenRef, setInitialMessages, setPaneKey, portRef, resetAdoption, commitActiveId }: Pick<ChatState, "lastConversationRef" | "activeIdRef" | "adoptingRef" | "switchSeqRef" | "writtenRef" | "setInitialMessages" | "setPaneKey" | "portRef" | "resetAdoption" | "commitActiveId">) {
  const [openingDraft] = useState(() => restoreOpeningDraft(createChatLocalId({}), lastConversationRef.current));
  const openingTarget = useRef<string | null>(null);
  const rememberOpeningTarget = useCallback((id: string) => { openingTarget.current ??= id; }, []);
  const [boundOpeningId, setBoundOpeningId] = useState<string | null>(null);
  const [load, setLoad] = useState<{ seq: number; detail?: string; retry?: () => void } | null>(null);
  const loadSeq = useRef<number | null>(null);
  const failedPane = useRef<string | null>(null);
  const loadBlocksSend = useCallback(() => loadSeq.current !== null && loadSeq.current === switchSeqRef.current, [switchSeqRef]);
  /**
   * Publishes `activeId` and `initialMessages` in one commit, and only once the transcript is in
   * hand.
   *
   * Setting `activeId` first is what the obvious version does, and it is wrong in a way that is
   * invisible in tests: `activeId` is `ChatPane`'s `key`, so assigning it remounts the pane
   * *immediately*, while `initialMessages` still holds the conversation being navigated away from.
   * `ChatPane` reads `initialMessages` at mount only, so the fresh transcript — arriving a tick
   * later — was silently discarded and the pane displayed the previous chat's messages under the
   * new chat's title.
   *
   * The display fault was the mild half. The pane then reported that stale transcript through
   * `onMessagesChange`, and because `writtenRef` for the newly selected conversation was still
   * empty, every one of those messages was queued as an unsaved message *belonging to the new
   * conversation*. Observed live: selecting an empty chat fired four `PUT`s carrying the previous
   * chat's messages. They 404'd only because those message ids already existed under their real
   * conversation — an accident of the primary key, not a safeguard. Seeding `writtenRef` in the
   * same commit as the id is what actually closes that hole.
   *
   * React batches both setters (and the ref write precedes them), so the pane remounts exactly
   * once, already knowing what it holds and what has been persisted.
   */
  const select = useCallback(
    function selectConversation(id: string, { restoreInPlace = false }: { restoreInPlace?: boolean } = {}) {
      // A remembered draft belongs to its intended conversation even if the list now picks another.
      if (restoreInPlace && openingDraft.storageId && openingTarget.current && openingTarget.current !== id) restoreInPlace = false;
      if (restoreInPlace) openingTarget.current = id;
      switchSeqRef.current += 1;
      const seq = switchSeqRef.current;
      loadSeq.current = seq;
      setLoad({ seq });
      const publish = (messages: ChatMessage[], paneKey?: string) => {
        writtenRef.current.set(id, new Set(messages.map(message => messageWriteKey({ message }, {}))));
        resetAdoption();
        setInitialMessages(messages);
        commitActiveId(id);
        if (paneKey !== undefined) setPaneKey(paneKey);
      };
      const retryingFailedPane = failedPane.current === id;
      const commit = (messages: ChatMessage[]) => {
        // A slower load for a conversation the user has since navigated away from must not land.
        if (switchSeqRef.current !== seq) return;
        loadSeq.current = null;
        setLoad(null);
        // A submitted turn owns the pane even if the remembered transcript is still loading.
        if (restoreInPlace && (activeIdRef.current !== null || adoptingRef.current !== null)) return;
        failedPane.current = null;
        // A user-initiated switch is exactly when remounting the pane IS the intent.
        const key = retryingFailedPane ? JSON.stringify([id, seq]) : id;
        publish(messages, restoreInPlace ? undefined : key);
        const bindsOpening = openingTarget.current === id;
        setBoundOpeningId(bindsOpening ? id : null);
        if (bindsOpening) openingTarget.current = null;
      };
      void loadSelectedTranscript(portRef.current, id).then(commit)
        .catch(error => {
          // A failed transcript never owns the pane or the saved draft, even if it was the newest selection.
          if (switchSeqRef.current !== seq) return;
          // Keep the person's selection visible with an empty transcript. The load token still blocks sending.
          if (!restoreInPlace) {
            failedPane.current = id;
            setBoundOpeningId(null);
            publish([], activeIdRef.current === id ? JSON.stringify([id, seq]) : id);
          }
          const detail = describeOpeningLoadFailure(error);
          setLoad({ seq, detail, retry: () => selectConversation(id, { restoreInPlace }) });
        });
    },
    // `commitActiveId` added: it's a `useCallback([], ...)`-wrapped setter (see its own
    // declaration above), stable for the component's lifetime — no-op addition, not a suppression.
    [resetAdoption, commitActiveId, switchSeqRef, writtenRef, setInitialMessages, setPaneKey, portRef, activeIdRef, adoptingRef, openingDraft],
  );
  return { select, rememberOpeningTarget, openingDraft, boundOpeningId, loadBlocksSend,
    load: load?.seq === switchSeqRef.current ? load : null };
}

/** Open ports can reject or throw before returning their promise. Both are load failures. */
async function loadSelectedTranscript(port: AssistantChatsPort, id: string): Promise<ChatMessage[]> {
  return port.loadMessages({ conversationId: id }, {});
}

/** The remembered conversation when it still exists, otherwise the host's pick. */
function chatToReopen({ decision, remembered, conversations, pick }: {
  decision: ReturnType<typeof resolveRememberedConversation>; remembered: string | null;
  conversations: Parameters<PickConversation>[0]["conversations"]; pick: PickConversation | undefined;
}): string | null {
  if (decision === "restore") return remembered;
  return pick?.({ conversations }) ?? null;
}

function useRestoreAssistantChat({ lastConversationRef, switchSeqRef, activeIdRef, adoptingRef, refresh, select, rememberOpeningTarget, pickConversation, keepPaneOnRestore }: Pick<ChatState, "lastConversationRef" | "switchSeqRef" | "activeIdRef" | "adoptingRef"> & { refresh: ChatList["refresh"]; select: ReturnType<typeof useAssistantChatSelection>["select"]; rememberOpeningTarget: (id: string) => void; pickConversation: PickConversation | undefined; keepPaneOnRestore: boolean }): void {
  // Captured once at mount, like the port and the store.
  const pickRef = useRef(pickConversation);
  /**
   * The mount-time list read, which also reopens the conversation this browser was last on.
   *
   * Declared after `select` because it calls it — moved here from beside `refresh` for that
   * reason only; the read itself is unchanged.
   *
   * The restore is skipped if the operator has already acted (switched, created, or sent a message
   * from the empty pane, which adopts a conversation) before the list arrived: their own action is
   * newer intent than a memory from the previous page load. `switchSeqRef` covers select/create,
   * `activeIdRef`/`adoptingRef` cover lazy adoption. Under StrictMode's double mount the first
   * restore's `select` bumps `switchSeqRef`, so the second one stands down rather than loading twice.
   */
  useEffect(() => {
    const store = lastConversationRef.current;
    const pick = pickRef.current;
    if (!store && !pick) {
      void refresh();
      return;
    }
    const remembered = store?.read() ?? null;
    if (keepPaneOnRestore && remembered !== null) rememberOpeningTarget(remembered);
    const intentAtMount = switchSeqRef.current;
    void refresh().then(({ conversations, failed }) => {
      const decision = resolveRememberedConversation({ remembered, conversations, listFailed: failed });
      if (store && decision === "forget") forgetRemembered(store, remembered);
      const untouched = switchSeqRef.current === intentAtMount && activeIdRef.current === null && adoptingRef.current === null;
      if (!untouched || failed) return;
      const target = chatToReopen({ decision, remembered, conversations, pick });
      if (target !== null) select(target, { restoreInPlace: keepPaneOnRestore });
    });
  }, [refresh, select, lastConversationRef, switchSeqRef, activeIdRef, adoptingRef, keepPaneOnRestore, rememberOpeningTarget]);
}

function useCreateAssistantChat({ switchSeqRef, writtenRef, setInitialMessages, setPaneKey, portRef, resetAdoption, commitActiveId, setConversations, markListMutated }: Pick<ChatState, "switchSeqRef" | "writtenRef" | "setInitialMessages" | "setPaneKey" | "portRef" | "resetAdoption" | "commitActiveId" | "setConversations"> & { markListMutated: ChatList["markListMutated"] }) {
  const create = useCallback(async () => {
    /*
     * The token is claimed BEFORE the request, and re-checked after.
     *
     * Claiming it after `createConversation()` resolved made "New" the winner of every race it
     * happened to finish last: click New, change your mind, pick chat B from the list, watch B load —
     * and then the earlier POST returns and yanks you into an empty new chat. Bumping up front
     * registers the intent at the moment of the click; re-checking means a selection made *after*
     * the click still wins, which is the ordering a user expects.
     *
     * The conversation row is still created either way. That is deliberate — it exists server-side,
     * and abandoning it silently would be worse than leaving an empty chat in the list.
     */
    switchSeqRef.current += 1;
    const seq = switchSeqRef.current;
    const conversation = await portRef.current.createConversation({}, {});
    // Both branches insert locally, so both have to invalidate an in-flight `refresh` — otherwise a
    // list snapshot taken before this POST lands overwrites the row that was just added.
    markListMutated();
    setConversations(prependConversation(conversation));
    // Superseded creations enter the list without stealing the user's current view.
    if (switchSeqRef.current !== seq) return;
    resetAdoption();
    commitActiveId(conversation.id);
    setInitialMessages([]);
    setPaneKey(conversation.id);
    writtenRef.current.set(conversation.id, new Set());
    // `commitActiveId` added: stable `useCallback([], ...)` wrapper, see `select`'s identical note.
  }, [markListMutated, resetAdoption, commitActiveId, switchSeqRef, portRef, setConversations, setInitialMessages, setPaneKey, writtenRef]);
  return create;
}

function useRemoveAssistantChat({ switchSeqRef, writtenRef, setInitialMessages, setPaneKey, portRef, resetAdoption, commitActiveId, activeIdRef, paneNonceRef, refresh, select, conversationsRef }: Pick<ChatState, "switchSeqRef" | "writtenRef" | "setInitialMessages" | "setPaneKey" | "portRef" | "resetAdoption" | "commitActiveId" | "activeIdRef" | "paneNonceRef"> & { refresh: ChatList["refresh"]; select: ReturnType<typeof useAssistantChatSelection>["select"]; conversationsRef: ChatList["conversationsRef"] }) {
  const remove = useCallback(
    async (id: string) => {
      await portRef.current.deleteConversation({ id }, {});
      writtenRef.current.delete(id);
      const snapshot = await refresh();
      if (activeIdRef.current !== id) return;
      /*
       * A stale snapshot must not be trusted for routing: if this list read landed superseded (the
       * user deleted something else while it was in flight), it can still name a conversation that
       * has since been deleted, and routing there would strand `activeId` on a row no fresh list
       * will ever contain again — `select`'s `.catch(() => commit([]))` even dresses that up as a
       * successful switch to an empty pane.
       *
       * `fresh` is exactly the signal for that, and the earlier gap was checking it for nothing:
       * this used `snapshot.conversations` regardless of `fresh`. Falling back to `conversationsRef`
       * — mirroring the last state this hook actually committed, kept current by the effect above —
       * instead of an unguarded stale read closes it: by the time this snapshot is judged stale,
       * whatever concurrent mutation outraced it has already had its own `refresh()` commit, which
       * is what "stale" means here. `id` is filtered out regardless, so the row just deleted can
       * never be the landing spot even from the fallback.
       */
      const remaining = (snapshot.fresh ? snapshot.conversations : conversationsRef.current).filter(
        (conversation) => conversation.id !== id,
      );
      // Land on the next most recent chat rather than an empty pane with no way back.
      const next = remaining[0]?.id ?? null;
      if (!next) {
        // Nothing left to land on. Bump the token so a switch still in flight cannot resurrect a
        // transcript into the now-empty pane.
        switchSeqRef.current += 1;
        commitActiveId(null);
        setInitialMessages([]);
        paneNonceRef.current += 1;
        setPaneKey(`new-${paneNonceRef.current}`);
        // The branch `resetAdoption` exists for: this is the one place `activeId` goes back to
        // `null`, which is the only state that re-enters the lazy-adoption path. Without this the
        // fresh pane inherits the deleted conversation's adoption and never persists again.
        resetAdoption();
        return;
      }
      /*
       * `select` and ONLY `select` — deliberately no `setActiveId(next)` first.
       *
       * Setting the id here looks harmless and is not: `activeId` is `ChatPane`'s `key`, so it
       * remounts the pane immediately with `initialMessages` still empty, and then `select`'s own
       * commit sets `activeId` to the value it ALREADY has. The key never changes again, so the pane
       * is never remounted, and `ChatPane` seeds `initialMessages` at mount only — nothing resets it
       * on a prop change. The empty transcript is therefore permanent, not a flicker: deleting the
       * active chat landed on the next one showing no history at all, and the next prompt was sent
       * without it as context. `select` alone publishes id, transcript and written-ids in one commit.
       */
      select(next);
    },
    // `commitActiveId` added (used a few lines above, in the "nothing left to land on" branch):
    // stable `useCallback([], ...)` wrapper, see `select`'s identical note.
    [refresh, resetAdoption, select, commitActiveId, portRef, writtenRef, activeIdRef, conversationsRef, switchSeqRef, setInitialMessages, paneNonceRef, setPaneKey],
  );
  return remove;
}

function useRenameAssistantChat({ setConversations, portRef, refresh, markListMutated, renameVersionRef, pendingRenamesRef }: Pick<ChatState, "setConversations" | "portRef"> & { refresh: ChatList["refresh"]; markListMutated: ChatList["markListMutated"]; renameVersionRef: ChatList["renameVersionRef"]; pendingRenamesRef: ChatList["pendingRenamesRef"] }) {
  const rename = useCallback(
    async (id: string, title: string) => {
      // Optimistic: a rename that only appears after a round-trip feels broken during the edit.
      // `markListMutated` for the same reason `create` needs it — this is a local write to the
      // list, so a refresh already in flight is now older than it. Without the mark, that older
      // response lands and the title visibly reverts to its previous value until the refresh below
      // corrects it a moment later.
      markListMutated();
      // Held until the PATCH settles, so any refresh landing in between re-applies this title
      // instead of trusting a server read that has not caught up yet.
      renameVersionRef.current += 1;
      const version = renameVersionRef.current;
      pendingRenamesRef.current.set(id, { version, title });
      setConversations((current) => renamedConversations({ current, id, title }));
      try {
        await portRef.current.renameConversation({ id, title }, {});
      } catch {
        // Swallowed as before — the trailing refresh shows whatever the server actually has, which
        // is the correct outcome for a failed rename too.
      } finally {
        // Only if no NEWER rename of this conversation has queued behind us.
        if (pendingRenamesRef.current.get(id)?.version === version) {
          pendingRenamesRef.current.delete(id);
        }
      }
      void refresh();
    },
    [markListMutated, refresh, renameVersionRef, pendingRenamesRef, setConversations, portRef],
  );
  return rename;
}

function describeSave(ports: AssistantChatsClientPorts, outcome: SaveOutcome, error: unknown): MessageSaveResult {
  if (outcome === "saved") return { outcome };
  const failure = error as { message?: unknown; code?: unknown } | undefined;
  const status = ports.statusOf({ error }, {});
  const fallback = status === undefined ? "CHAT_SAVE_FAILED" : `HTTP_${status}`;
  return {
    outcome,
    reason: typeof failure?.message === "string" && failure.message ? failure.message : "The message could not be saved.",
    code: typeof failure?.code === "string" ? failure.code : fallback,
  };
}

function useTrackedAssistantMessageSave({ messagePendingRef, disposedRef, runStubPendingRef, portRef, ports, saveWithRetry, onMessageSave }: Pick<ChatState, "messagePendingRef" | "disposedRef" | "runStubPendingRef" | "portRef"> & { ports: AssistantChatsClientPorts; saveWithRetry: SaveWithRetry; onMessageSave: UseAssistantChatsOptions["onMessageSave"] }) {
  /** Writes that last failed, so a repeat of one is not reported as stored. */
  const failuresRef = useRef<Map<string, MessageSaveResult>>(new Map());
  // A ref keeps the save's identity stable when the host passes a new callback each render.
  const reportRef = useRef(onMessageSave);
  reportRef.current = onMessageSave;
  const saveTrackedMessage = useCallback(({ conversationId, message }: { conversationId: string; message: ChatMessage }, _optional = {}): Promise<MessageSaveResult> => {
    const pending = messagePendingRef.current.get(conversationId) ?? new Map<string, Promise<MessageSaveResult>>();
    messagePendingRef.current.set(conversationId, pending);
    const key = messageWriteKey({ message }, {});
    const existing = pending.get(key);
    if (existing) return existing;
    const isDisposed = () => disposedRef.current;
    const write = (async () => {
      await runStubPendingRef.current.get(conversationId)?.get(key);
      let failure: unknown;
      const outcome = await saveWithRetry(portRef.current, conversationId, message, isDisposed, error => { failure = error; });
      const result = describeSave(ports, outcome, failure);
      const failureKey = JSON.stringify([conversationId, key]);
      if (result.outcome === "saved") failuresRef.current.delete(failureKey);
      else failuresRef.current.set(failureKey, result);
      try {
        reportRef.current?.({ conversationId, messageId: message.id, result });
      } catch (error) {
        logger.warn({ message: "CHAT_SAVE_REPORT_FAILED: onMessageSave threw." }, { error });
      }
      return result;
    })();
    pending.set(key, write);
    void write.then(() => {
      pending.delete(key);
      if (pending.size === 0) messagePendingRef.current.delete(conversationId);
    });
    return write;
  }, [messagePendingRef, disposedRef, runStubPendingRef, saveWithRetry, portRef, ports]);
  const failureFor = useCallback((conversationId: string, key: string) =>
    failuresRef.current.get(JSON.stringify([conversationId, key])), []);
  return { saveTrackedMessage, failureFor };
}

type TrackedSave = ReturnType<typeof useTrackedAssistantMessageSave>;

function useFlushAssistantMessages({ writtenRef, activeIdRef, refresh, saveTrackedMessage }: Pick<ChatState, "writtenRef" | "activeIdRef"> & { refresh: ChatList["refresh"]; saveTrackedMessage: TrackedSave["saveTrackedMessage"] }) {
  /** Writes whatever in `messages` has settled and is not already stored, into `conversationId`. */
  const flush = useCallback(
    (conversationId: string, messages: ChatMessage[]) => {
      const written = writtenRef.current.get(conversationId) ?? new Set<string>();
      writtenRef.current.set(conversationId, written);

      // Keyed by message id AND run id (see `messageWriteKey`), so a retry's new run is saved too.
      const pending = persistableMessages({ messages }, {}).filter((m) => !written.has(messageWriteKey({ message: m }, {})));
      if (pending.length === 0) return;

      // Marked before the request resolves so a second `onMessagesChange` arriving mid-flight —
      // which it will, since deltas keep coming — does not queue the same message twice.
      for (const message of pending) written.add(messageWriteKey({ message }, {}));

      void Promise.all(
        pending.map(async (message) => {
          return {
            message,
            outcome: (await saveTrackedMessage({ conversationId, message }, {})).outcome,
          };
        }),
      ).then((results) => {
        /*
         * Un-marked ONLY when the write could plausibly succeed later.
         *
         * Un-marking on any failure — which this did — turns a permanent error into a permanent
         * load: the id goes back in the queue, the next `onMessagesChange` re-sends it, it fails
         * identically, and it is un-marked again. One 400 therefore issues a doomed request on
         * every subsequent delta for the rest of the session, and they accumulate as more messages
         * fail the same way. `saveWithRetry` has already spent its attempts by this point, so
         * "exhausted" is the only outcome where another try is worth queueing at all.
         *
         * `some`, not "all succeeded": one message failing must not suppress the list refresh for
         * the others. The first turn is what gives an untitled chat its name server-side, and
         * `messageCount` changes on every turn, so the list needs re-reading rather than patching.
         * A write that spent its whole ladder on 404s means this conversation may no longer exist —
         * re-read so the switcher stops showing a row the server has already forgotten, rather than
         * leaving the pane to grind out doomed writes with nothing visible anywhere in the UI.
         * See {@link summarizeFlushOutcomes} for the decision itself.
         */
        const { idsToRelease, shouldRefresh } = summarizeFlushOutcomes(
          results,
          activeIdRef.current === conversationId,
        );
        for (const id of idsToRelease) written.delete(id);
        if (shouldRefresh) void refresh();
      });
    },
    [refresh, saveTrackedMessage, writtenRef, activeIdRef],
  );
  return flush;
}

function usePersistAssistantTurn({ writtenRef, messagePendingRef, saveTrackedMessage, failureFor }: Pick<ChatState, "writtenRef" | "messagePendingRef"> & TrackedSave) {
  /**
   * Writes ONE user turn durably, right now, and resolves with how it ended.
   *
   * Defect 2 of the 2026-09-11 chat-lifecycle repair. Until this existed, the only writer of a user
   * turn was {@link flush} — driven asynchronously off `onMessagesChange` deltas, with no ordering
   * relationship at all to `assistant-transport.ts`'s `POST /api/runs`. The two are not atomic: a
   * run could be (and was) dispatched while the message it was dispatched for had not been written
   * anywhere, so a failure in that window left the user's words in a browser tab and nowhere else.
   * `startRun` awaits this first, including any PUT already scheduled by `flush`. Acceptance also
   * persists the exact user payload with its stub, covering exhausted browser writes and tab loss.
   *
   * Shares `writtenRef` with `flush` deliberately — that is what makes the two writers cooperate
   * rather than duplicate. The id is marked before the request for the same reason `flush` marks
   * before its own resolves (a delta arriving mid-flight must not queue the same message again),
   * and released again on a failure `saveWithRetry` has already given up on, so `flush` still gets
   * its chance rather than the message being silently recorded as stored.
   *
   * @param conversationId - The conversation the turn belongs to. Supplied by the caller (which has
   *   just resolved it through {@link ensureConversationId}) rather than read from `activeIdRef`,
   *   so a run and its message can never land in two different conversations.
   * @param message - The exact `ChatMessage` being sent. Its `id` is the idempotency key:
   *   `saveMessage` PUTs to `/messages/<id>`, so writing the same message twice is one row.
   * @returns `saved`, or the failure with its reason and code. Never rejects: a caller that cannot make
   *   the turn durable must still be able to send it.
   * @complexity O(1) plus one PUT and its retry ladder.
   */
  const persistUserTurn = useCallback(async (conversationId: string, message: ChatMessage): Promise<MessageSaveResult> => {
    const written = writtenRef.current.get(conversationId) ?? new Set<string>();
    writtenRef.current.set(conversationId, written);
    const key = messageWriteKey({ message }, {});
    // A new chat's first delta often reaches flush before transport reaches this method. The
    // dedup bit then means "scheduled", not "committed"; wait on the same PUT before dispatch.
    const pending = messagePendingRef.current.get(conversationId)?.get(key);
    if (pending) return pending;
    if (written.has(key)) return failureFor(conversationId, key) ?? { outcome: "saved" };
    written.add(key);

    const result = await saveTrackedMessage({ conversationId, message }, {});
    // Same rule `summarizeFlushOutcomes` applies to a settled batch, for the same reason: only an
    // outcome that could plausibly succeed later is worth handing back to `flush`. Re-queueing a
    // permanent failure would make every later delta re-send a doomed request.
    if (result.outcome !== "saved") written.delete(key);
    return result;
  }, [saveTrackedMessage, failureFor, writtenRef, messagePendingRef]);
  return persistUserTurn;
}

function usePersistAssistantStub({ runStubWrittenRef, writtenRef, runStubPendingRef, portRef, ports }: Pick<ChatState, "runStubWrittenRef" | "writtenRef" | "runStubPendingRef" | "portRef"> & { ports: AssistantChatsClientPorts }) {
  /**
   * Writes the ONE extra durable row a future reattach needs: a non-terminal assistant message's
   * `runId`, captured the moment it appears — see `assistant-chats.ts`'s {@link activeRunStub} for
   * why this is not already covered by {@link flush}.
   *
   * Deliberately best-effort and silent on a PERMANENT failure, unlike {@link persistUserTurn}: a
   * lost stub write only means a future reattach has nothing to find for this run, the same
   * degraded-but-safe outcome as today (nothing reattaches yet regardless — see the 2026-09-11
   * investigation this exists for). It must never surface as a chat-breaking error over what is, at
   * worst, a missed optimization. A TRANSIENT failure (503, a dropped connection) is left for the
   * next delta to retry for free: `id` is released so a later call with the same message id tries
   * again, exactly like {@link persistUserTurn}'s own release-on-failure.
   *
   * No retry ladder of its own (unlike `persistUserTurn`'s `saveWithRetry`): the run is still
   * streaming, so another `onMessagesChange` delta — and therefore another chance — arrives on its
   * own within moments. A run that ends before any further delta fires has nothing left worth
   * reattaching to anyway.
   *
   * Daemon acceptance now closes that former gap before dispatch. This best-effort path remains
   * only for request-bound BYOK/AG-UI; browser daemon stubs cannot own durable attempt state.
   * @complexity O(1) plus at most one `PUT`.
   */
  const persistRunStub = useCallback((conversationId: string, message: ChatMessage): void => {
    // Daemon acceptance commits the stub before dispatch; browser snapshots cannot own it.
    if (message.runId && !ports.requestRunPrefixes.some(prefix => message.runId!.startsWith(prefix))) return;
    const written = runStubWrittenRef.current.get(conversationId) ?? new Set<string>();
    runStubWrittenRef.current.set(conversationId, written);
    // Per run, not per message id: a retry reuses the id with a new run (see `messageWriteKey`).
    const key = messageWriteKey({ message }, {});
    if (written.has(key)) return;
    // This run's final result is already saved. A retry resets the message to `queued` while it still
    // carries the OLD run id; writing that would put a stale stub over the saved answer.
    if (writtenRef.current.get(conversationId)?.has(key)) return;
    written.add(key);
    const pending = runStubPendingRef.current.get(conversationId) ?? new Map<string, Promise<void>>();
    runStubPendingRef.current.set(conversationId, pending);
    const write = portRef.current.saveMessage({ conversationId, message }, {}).catch(() => {
      written.delete(key);
    }).finally(() => {
      pending.delete(key);
      if (pending.size === 0) runStubPendingRef.current.delete(conversationId);
    });
    pending.set(key, write);
  }, [ports, runStubWrittenRef, writtenRef, runStubPendingRef, portRef]);
  return persistRunStub;
}

function useAdoptAssistantChat({ activeIdRef, adoptionGenRef, adoptingRef, portRef, setConversations, writtenRef, commitActiveId, markListMutated }: Pick<ChatState, "activeIdRef" | "adoptionGenRef" | "adoptingRef" | "portRef" | "setConversations" | "writtenRef" | "commitActiveId"> & { markListMutated: ChatList["markListMutated"] }) {
  /**
   * This pane's conversation id, adopting one if that is what it takes — the single owner of lazy
   * adoption, awaited by {@link onMessagesChange} below and by `assistant-transport.ts`'s `startRun`
   * (via `AssistantDock`'s `useAssistantTransport`).
   *
   * `startRun` is the reason this is exposed rather than staying inline in `onMessagesChange`.
   * Adoption used to be reachable ONLY from a message delta, and `@jini-ai/chat`'s
   * `useChatPane.sendPrompt` freezes `runContext(...)` into the run's context object BEFORE it calls
   * `conversation.sendMessage(...)` — the very call that produces that first delta. So on turn 1 the
   * run was always dispatched with no `conversationId`, `agent-daemon-server.ts`'s `onStarted` skipped
   * its whole session-capture subscription (`if (conversationId !== undefined)`), and the agent-CLI
   * session id turn 2 needed to resume was never stored. Turn 2 then started cold while the client,
   * trusting that resume, had sent only the bare latest user message: the conversation's history was
   * gone, silently, at exactly the turn-1→turn-2 boundary of every chat.
   *
   * `setActiveId` WITHOUT `setPaneKey`: the pane may be mid-run and is keyed on `paneKey`, so leaving
   * that alone is what keeps this invisible to the user. Re-keying here would remount the pane and
   * destroy the reply currently streaming into it.
   *
   * @returns The conversation id writes and runs for this pane belong to, or `null` when creation
   *   failed. Never rejects — a caller that cannot get an id (`startRun`) must still be able to send
   *   the turn: one run with no resumable session is a far smaller loss than a run that never happens.
   * @complexity O(1) plus at most one `POST /conversations`, shared across concurrent callers.
   */
  const ensureConversationId = useCallback((): Promise<string | null> => {
    const active = activeIdRef.current;
    if (active) return Promise.resolve(active);

    /*
     * The adoption generation is READ here, and `resetAdoption` is the only thing that bumps it.
     *
     * Deliberately NOT `switchSeqRef`. That token is bumped at the *call* of `select`/`create`,
     * so an adoption starting after the click reads the already-bumped value, matches it when the
     * adoption resolves, and publishes `activeId` into a pane that has since been re-keyed to
     * someone else's transcript. `adoptionGenRef` moves with the commit rather than the intent,
     * which is the thing this actually needs to be later than.
     */
    const generation = adoptionGenRef.current;
    // `??=` so a run start and the deltas racing it await ONE creation, not two — otherwise a single
    // turn splits across two conversations, the run filed under one and the messages under the other.
    const adoption = (adoptingRef.current ??= portRef.current
      .createConversation({}, {})
      .then((conversation) => {
        markListMutated();
        setConversations(prependConversation(conversation));
        writtenRef.current.set(conversation.id, new Set());
        // Superseded: the row exists and shows up in the list, but the pane that asked for it is
        // gone, so pointing `activeId` at it would send the NEXT pane's writes here. The caller's
        // own follow-up still runs either way — those messages came from the pane that asked for
        // this conversation, and dropping them would be the data loss adoption exists to prevent.
        if (adoptionGenRef.current === generation) commitActiveId(conversation.id);
        return conversation.id;
      })
      .catch(() => null));

    void adoption.then((id) => {
      /*
       * Cleared so a later turn can retry; keeping a rejected promise would wedge persistence for
       * the rest of the session.
       *
       * Guarded on identity, because a bare `adoptingRef.current = null` clears whatever is there
       * NOW, which need not be this promise. A stale adoption rejecting late would wipe a newer one
       * that is still in flight, and the next delta would start a third — two conversations created
       * for one turn, with the same messages flushed into both and whichever resolved last taking
       * `activeId`.
       */
      if (!id && adoptingRef.current === adoption) adoptingRef.current = null;
    });

    return adoption;
  }, [markListMutated, commitActiveId, activeIdRef, adoptionGenRef, adoptingRef, portRef, setConversations, writtenRef]);
  return ensureConversationId;
}

function useAssistantMessageChanges({ activeIdRef, flush, ensureConversationId, persistRunStub }: Pick<ChatState, "activeIdRef"> & { flush: ReturnType<typeof useFlushAssistantMessages>; ensureConversationId: ReturnType<typeof useAdoptAssistantChat>; persistRunStub: ReturnType<typeof usePersistAssistantStub> }) {
  const onMessagesChange = useCallback(
    (messages: ChatMessage[]) => {
      // Computed once up front, independent of which branch below actually runs — both need it, and
      // it is O(1) (last element only, see `activeRunStub`'s own doc), so there is no cost to paying
      // it on every delta even on the branch that turns out not to use it.
      const stub = activeRunStub({ messages }, {});
      const conversationId = activeIdRef.current;
      if (conversationId) {
        if (stub) persistRunStub(conversationId, stub);
        flush(conversationId, messages);
        return;
      }

      /*
       * No conversation is active — and this is the DEFAULT state, not an edge case. Nothing selects
       * a conversation on mount, so opening the admin and typing straight into the dock (without
       * first clicking "New" or picking from history) landed here, where the old code simply
       * returned. The run worked on screen and neither turn was ever stored: the entire conversation
       * vanished on reload, silently, on the most common path through the feature.
       *
       * So adopt one lazily, at the first moment there is actually something to save. Created on
       * demand rather than on mount, because a row per admin page-load would litter the switcher with
       * empty conversations. `startRun` now usually gets here first (see {@link ensureConversationId}),
       * in which case `??=` makes this await that same creation rather than starting a second.
       */
      if (persistableMessages({ messages }, {}).length === 0 && !stub) return;

      void ensureConversationId().then((id) => {
        if (!id) return;
        if (stub) persistRunStub(id, stub);
        flush(id, messages);
      });
    },
    // Adoption itself now lives in `ensureConversationId` (stable `useCallback`, see its own doc),
    // so `markListMutated`/`commitActiveId` are no longer read here.
    [flush, ensureConversationId, persistRunStub, activeIdRef],
  );
  return onMessagesChange;
}

function useAssistantChats(
  { port, ports, saveWithRetry }: { port: AssistantChatsPort; ports: AssistantChatsClientPorts; saveWithRetry: SaveWithRetry },
  { lastConversation, pickConversation, onMessageSave, backgroundRuns, keepPaneOnRestore = false }: UseAssistantChatsOptions = {},
): UseAssistantChats {
  const state = useAssistantChatState(port, { ...(lastConversation === undefined ? {} : { lastConversation }) });
  const { conversations, activeId, paneKey, initialMessages, activeIdRef, adoptionGenRef, disposedRef } = state;
  // Selection invalidates the old pane before publishing the new id, even before React remounts.
  const paneGeneration = adoptionGenRef.current;
  const observeBackgroundRun = useBackgroundRunFinish({ port: backgroundRuns, activeIdRef, initialMessages, activeId });
  const list = useAssistantChatList(state);
  const selection = useAssistantChatSelection(state);
  const { select, rememberOpeningTarget, loadBlocksSend } = selection;
  useRestoreAssistantChat({ ...state, refresh: list.refresh, select, rememberOpeningTarget, pickConversation, keepPaneOnRestore });
  const create = useCreateAssistantChat({ ...state, markListMutated: list.markListMutated });
  const remove = useRemoveAssistantChat({ ...state, refresh: list.refresh, conversationsRef: list.conversationsRef, select });
  const rename = useRenameAssistantChat({ ...state, ...list });
  const { saveTrackedMessage, failureFor } = useTrackedAssistantMessageSave({ ...state, ports, saveWithRetry, onMessageSave });
  const flush = useFlushAssistantMessages({ ...state, refresh: list.refresh, saveTrackedMessage });
  const persistUserTurn = usePersistAssistantTurn({ ...state, saveTrackedMessage, failureFor });
  const persistRunStub = usePersistAssistantStub({ ...state, ports });
  const ensureConversationId = useAdoptAssistantChat({ ...state, markListMutated: list.markListMutated });
  const onMessagesChange = useAssistantMessageChanges({ ...state, flush, ensureConversationId, persistRunStub });
  const fork = useForkFromMessage({ source: state, summarize: ports.summarizeFork, port: {
    create: firstMessage => port.createConversation({ firstMessage }, {}),
    save: input => port.saveMessage(input, {}),
    remove: id => port.deleteConversation({ id }, {}),
    select: conversation => {
      list.markListMutated();
      state.setConversations(prependConversation({ ...conversation, messageCount: 1 }));
      select(conversation.id);
    },
  } });
  const [queueMemory] = useState(createChatQueueMemory);
  // Boundary adapters keep the hook's stable action identities and lexical race guards intact.
  const actions = useMemo(() => ({
    select: ({ id }: { id: string }, _options: Record<string, never> = {}) => select(id),
    create: (_required: Record<string, never>, _options: Record<string, never> = {}) => create(),
    remove: async ({ id }: { id: string }, _options: Record<string, never> = {}) => {
      await remove(id);
      queueMemory.release({ conversationId: id });
    },
    rename: ({ id, title }: { id: string; title: string }, _options: Record<string, never> = {}) => rename(id, title),
    onMessagesChange: ({ messages }: { messages: ChatMessage[] }, _options: Record<string, never> = {}) => {
      if (disposedRef.current || adoptionGenRef.current !== paneGeneration) return;
      observeBackgroundRun(activeIdRef.current, messages);
      fork.observeMessages(messages);
      onMessagesChange(messages);
    },
    // Pane-scoped like `onMessagesChange`: a superseded pane must not be handed the id of the chat now on screen.
    ensureConversationId: (_required: Record<string, never>, _options: Record<string, never> = {}) =>
      adoptionGenRef.current === paneGeneration && !loadBlocksSend() ? ensureConversationId() : Promise.resolve(null),
    persistUserTurn: ({ conversationId, message }: { conversationId: string; message: ChatMessage }, _options: Record<string, never> = {}) => persistUserTurn(conversationId, message),
  }), [select, create, remove, rename, onMessagesChange, ensureConversationId, persistUserTurn, fork.observeMessages, observeBackgroundRun, activeIdRef, adoptionGenRef, disposedRef, paneGeneration, queueMemory, loadBlocksSend]);
  return { conversations, activeId, paneKey, initialMessages, queueMemory, ...actions,
    ...openingView({ activeId, paneKey, keepPaneOnRestore, selection }),
    onForkFromMessage: fork.onForkFromMessage, forkError: fork.error };
}


function openingView({ activeId, paneKey, keepPaneOnRestore, selection }: {
  activeId: string | null; paneKey: string; keepPaneOnRestore: boolean; selection: ReturnType<typeof useAssistantChatSelection>;
}): Pick<UseAssistantChats, 'hydrateInitialMessages' | 'openingDraft' | 'conversationLoading' | 'loadFailure'> {
  const { openingDraft, boundOpeningId } = selection;
  const inPlace = keepPaneOnRestore && paneKey === "new";
  const bound = activeId !== null && activeId === boundOpeningId;
  return {
    ...(inPlace && activeId !== null ? { hydrateInitialMessages: true } : {}),
    ...(inPlace || bound ? { openingDraft } : {}),
    ...openingLoadView(selection.load),
  };
}


function openingLoadView(load: ReturnType<typeof useAssistantChatSelection>['load']): Pick<UseAssistantChats, 'conversationLoading' | 'loadFailure'> {
  if (!load) return {};
  const { detail, retry } = load;
  return { conversationLoading: true, ...(retry && detail !== undefined ? { loadFailure: { detail, retry } } : {}) };
}


function renamedConversations({ current, id, title }: { current: AssistantConversation[]; id: string; title: string }): AssistantConversation[] {
  return current.map(conversation => conversation.id === id ? { ...conversation, title, titleSource: "manual" as const } : conversation);
}

function prependConversation(conversation: AssistantConversation) {
  return (current: AssistantConversation[]) => [conversation, ...current];
}
