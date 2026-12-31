import { joinInputProvenance, type ChatInputProvenance } from '../../core/message-origin.js';
import type { ObservedChatPane } from '@jini-ai/core/contracts/site/chat-core';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import { acceptedInputsFromMessages, acceptedInputUserEvent, projectAcceptedInputEvents, type AcceptedChatInput } from '../../core/accepted-input.js';
import { redactUserHistory, redactUserMessage, type UserTextRedactionOptions } from '../../core/user-text-redaction.js';
import { preserveAssistantContent, mergeRunEvents } from '../../core/durable-projection.js';
/**
 * @module useConversation
 *
 * Owns the message array, an optimistic user-message append, a scroll-intent
 * flag, and the active conversation id. Reconciles `useRunStream`'s live
 * `AgentEvent[]` into the streaming assistant message's `events`/`content`
 * as they arrive, and finalizes it once the run reaches a terminal status.
 * Per `ADS-memory/reports/jini-port/recon/r4b-webui-design.md` §4.
 *
 * Mutations reach the transport only through the composed `useRunStream` —
 * this hook never imports `fetch`/`EventSource` itself.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ChatAttachment, ChatMessage, ChatRunStatus } from '../../core/index.js';
import { assistantContentFromEvents, isTerminalRunStatus } from '../../core/index.js';
import type { ChatTransport, DuplicateRunSettlement, RunContext } from '../../core/index.js';
import { availableMessageId } from './available-message-id.js';
import { mergeSavedHistory, mergeSavedMessages, type OwnTurns } from './saved-history.js';
import { preparedQueueText } from './prepared-queue-text.js';
import { restoreDuplicateAttempt, type ConversationAttempt } from './conversation-attempt.js';
import { useRunStream, type StartRunOptions, type UseRunStreamResult } from './useRunStream.js';

export interface UseConversationOptions extends UserTextRedactionOptions {
  report?: Pick<Logger, 'error'> | undefined;
  useRunStreamHook?: typeof useRunStream;
  pane?: ObservedChatPane;
  /** Host readiness gate shared with composer sends; defaults to ready for legacy hosts. */
  turnReady?: boolean;
  /** Restore opaque grant context after reload, using V1's original user identity.
   * Return current authorized grants only; this hook never persists context or grants in messages.
   * The typed and ownership claims arrive only when the person sends a refused input again; `retry`
   * passes none, because stored messages do not prove them. */
  resolveRetryContext?: (required: { userMessageId: string } & ChatInputProvenance, options?: {}) => RunContext | undefined;
  transport: ChatTransport;
  initialMessages?: ChatMessage[];
  /** Hydrate an initially unkeyed pane when the host reopens its remembered chat. */
  hydrateInitialMessages?: boolean;
  /** Optional host loader and browser ports, e.g. `{ loadMessages, visibility: document, focus: window }`; refresh stays passive. */
  refreshSignal?: {
    loadMessages: () => Promise<ChatMessage[]>; visibility: EventTarget & { readonly visibilityState: string }; focus: EventTarget;
    /** Calls `onChange` when saved messages may have changed and returns the unsubscribe. A host that
     *  can announce changes replaces the five-second idle poll with this. Each call refreshes the
     *  whole saved history, for every agent. */
    subscribe?: (required: { onChange: () => void }) => () => void;
  };
  conversationId?: string | null;
  agentId?: string;
  /** Defaults to a `crypto.randomUUID()`-based id generator when available, else decimal entropy. */
  createMessageId?: () => string;
  random?: () => number;
}

export interface SendMessageOptions {
  [preparedQueueText]?: true;
  /** Continue the queue without replaying this interrupted turn. */
  continueAfterAssistantId?: string;
  /** Queue flushes reuse the input receipts recorded when they were queued. */
  acceptedInputs?: AcceptedChatInput[];
  provenance?: ChatInputProvenance;
  /** Called after transport acceptance; rejection never consumes the draft or recall slot. */
  onAccepted?: (input: { inputs: AcceptedChatInput[] }) => void;
  /** Non-secret signal from a composer that already sanitized the content before this boundary. */
  secretRedaction?: ChatMessage['secretRedaction'];
  /** Picked directory paths, kept byte-exact and separate from upload references. */
  folders?: string[];
  attachments?: ChatAttachment[];
  context?: RunContext;
  agentId?: string;
}

export interface UseConversationResult {
  messages: ChatMessage[];
  conversationId: string | null;
  isStreaming: boolean;
  error: Error | null;
  /**
   * Why the newest send never became a run (refused, unreachable, or the connection dropped before
   * acceptance), or `null`. Its optimistic bubbles are already gone, so a host shows this beside the
   * composer and offers to send the refused text again. Cleared by the next send.
   */
  sendError: Error | null;
  /** A refused replacement start leaves the original reply in the transcript. */
  retryError?: Error | null;
  /** `true` when new content just arrived and nothing has told the hook the user already scrolled away — a `<MessageList>` reads this to decide whether to auto-scroll. */
  scrollIntent: boolean;
  sendMessage: (content: string, options?: SendMessageOptions) => Promise<void>;
  cancel: () => void;
  /** Explicit Send now waits for host cancellation before starting another turn. */
  cancelAndWait: () => Promise<void>;
  /** Re-send the same content as a failed/canceled assistant message's preceding user turn. */
  retry: (assistantMessageId: string) => Promise<void>;
  setMessages: (updater: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
  /** Called by `<MessageList>` once it has scrolled to the newest content. */
  acknowledgeScroll: () => void;
}

function defaultCreateMessageId({ random }: { random: () => number }, _options = {}): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `msg-${Date.now()}-${Math.floor(random() * Number.MAX_SAFE_INTEGER)}`;
}

function pendingUserMessage(
  { content, sendOptions, userMessageId }: { content: string; sendOptions: SendMessageOptions; userMessageId: string },
  options: UserTextRedactionOptions = {},
): ChatMessage {
  const message: ChatMessage = {
    id: userMessageId,
    role: 'user',
    inputPending: true,
    ...(sendOptions.acceptedInputs ? { events: sendOptions.acceptedInputs.map(input => acceptedInputUserEvent({ input }, { receipt: 'accepted' })) } : {}),
    content,
    createdAt: Date.now(),
    ...(sendOptions.secretRedaction ? { secretRedaction: sendOptions.secretRedaction } : {}),
    ...(sendOptions.folders ? { folders: sendOptions.folders } : {}),
    ...(sendOptions.attachments ? { attachments: sendOptions.attachments } : {}),
  };
  const safe = sendOptions[preparedQueueText] ? message : redactUserMessage({ message }, options).message;
  if (!sendOptions.provenance || sendOptions.acceptedInputs) return safe;
  return { ...safe, events: acceptedSendInputs({ sendOptions, userMessage: safe })
    .map(input => acceptedInputUserEvent({ input })) };
}

/** A checkpoint's run id proves acceptance even if the original start request is still pending.
 * @returns A copy with pending state cleared only for this run's preceding user row; no I/O.
 * @complexity O(1) time/space, called in the existing transcript reconciliation pass.
 */
function acceptPendingUserMessage({ message, reply, assistantId, runId }: {
  message: ChatMessage; reply: ChatMessage | undefined; assistantId: string; runId: string | null;
}, _options = {}): ChatMessage {
  if (!message.inputPending || reply?.id !== assistantId || runId === null) return message;
  return { ...message, inputPending: false };
}

/** The queued assistant bubble a send opens; the run's events fill it in. */
function pendingAssistantMessage({ id }: { id: string }, { agentId }: { agentId?: string | undefined } = {}): ChatMessage {
  return {
    id,
    role: 'assistant',
    content: '',
    ...(agentId !== undefined ? { agentId } : {}),
    runStatus: 'queued',
    createdAt: Date.now(),
    startedAt: Date.now(),
  };
}

/** What `run.start` receives for one send: only the options the caller actually set. */
function runStartInput(
  { userMessageId, assistantMessageId, history, conversationId, sendOptions }: { userMessageId: string; assistantMessageId: string; history: ChatMessage[]; conversationId: string | null; sendOptions: SendMessageOptions },
  { agentId }: { agentId?: string | undefined } = {},
): StartRunOptions {
  return {
    userMessageId,
    // Reply IDs already change on explicit Retry, so they also identify provider attempts.
    attemptId: assistantMessageId,
    ...(sendOptions.continueAfterAssistantId === undefined ? {} : { continueAfterAssistantId: sendOptions.continueAfterAssistantId }),
    assistantMessageId,
    history,
    ...(agentId !== undefined ? { agentId } : {}),
    conversationId,
    ...(sendOptions.folders !== undefined ? { folders: sendOptions.folders } : {}),
    ...(sendOptions.attachments !== undefined ? { attachments: sendOptions.attachments } : {}),
    ...(sendOptions.context !== undefined ? { context: sendOptions.context } : {}),
  };
}

interface ConversationSession {
  options: UseConversationOptions;
  run: UseRunStreamResult;
  createMessageId: () => string;
  messagesRef: { current: ChatMessage[] };
  activeAssistantIdRef: { current: string | null };
  attemptRef: { current: ConversationAttempt | null };
  requestContexts: Map<string, RunContext>;
  refusedInputRef: { current: ChatMessage | null };
  ownTurnIds: Set<string>;
  setMessagesState: Dispatch<SetStateAction<ChatMessage[]>>;
  setScrollIntent: Dispatch<SetStateAction<boolean>>;
  setRefusal: Dispatch<SetStateAction<'send' | 'retry' | null>>;
}

export function useConversation(options: UseConversationOptions): UseConversationResult {
  const { transport, conversationId = null, useRunStreamHook = useRunStream } = options;
  const defaultMessageId = useCallback(() => defaultCreateMessageId({ random: options.random ?? Math.random }), [options.random]);
  const [messages, setMessagesState] = useState<ChatMessage[]>(() => redactUserHistory({ history: options.initialMessages ?? [] },
    { ...(options.redactUserText ? { redactUserText: options.redactUserText } : {}) }));
  const [scrollIntent, setScrollIntent] = useState(false);
  const [refusal, setRefusal] = useState<'send' | 'retry' | null>(null);
  const activeAssistantIdRef = useRef<string | null>(null);
  const attemptRef = useRef<ConversationAttempt | null>(null);
  const requestContexts = useRef(new Map<string, RunContext>()).current;
  const refusedInputRef = useRef<ChatMessage | null>(null);
  const ownTurnIds = useRef(new Set<string>()).current;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const onDuplicate = useCallback((settlement: DuplicateRunSettlement) => settleConversationDuplicate({
    settlement, attemptRef, activeAssistantIdRef, setMessagesState,
  }), []);
  const run = useRunStreamHook({ transport }, { report: options.report, onDuplicate, pane: options.pane, conversationId });
  const session: ConversationSession = { options, run, createMessageId: options.createMessageId ?? defaultMessageId,
    messagesRef, activeAssistantIdRef, attemptRef, requestContexts, refusedInputRef, ownTurnIds, setMessagesState, setScrollIntent, setRefusal };
  useEffect(() => subscribeConversationRefresh({ session }), [options.refreshSignal, options.agentId, run.isStreaming, options.report]);
  // Apart from the idle refresh: an announcement made during a local turn is not made again.
  useEffect(() => subscribeHostHistory({ session }), [options.refreshSignal, options.report]);
  // Initial messages are read once. Hosts remount the pane on conversation switch. The initial reopen can hydrate the unbound pane below.
  const initialMessagesRef = useRef(options.initialMessages);
  useEffect(() => { reattachConversation({ session, initialMessages: initialMessagesRef.current }); }, []);
  const openedWithoutId = useRef(conversationId === null);
  useEffect(() => {
    const { hydrateInitialMessages, initialMessages, redactUserText } = options;
    if (!hydrateInitialMessages || !openedWithoutId.current || !conversationId || initialMessages === initialMessagesRef.current) return;
    openedWithoutId.current = false;
    const history = redactUserHistory({ history: initialMessages ?? [] }, redactUserText ? { redactUserText } : {});
    setMessagesState(history);
    reattachConversation({ session, initialMessages: history });
  }, [options.hydrateInitialMessages, options.initialMessages, conversationId]);
  useEffect(() => { reconcileConversationRun({ session }); }, [run.events, run.status, run.runId]);
  const sendMessage = useCallback<UseConversationResult['sendMessage']>((content, sendOptions = {}) =>
    sendConversationMessage({ session, content, sendOptions }), [session]);
  const retry = useCallback((assistantMessageId: string) => retryConversationMessage({ session, assistantMessageId }), [session]);
  const cancel = useCallback(() => run.cancel(), [run]);
  const cancelAndWait = useCallback(() => cancelConversationAndWait({ session }), [run.cancelAndWait]);
  const acknowledgeScroll = useCallback(() => setScrollIntent(false), []);
  return useMemo(() => ({ messages, conversationId, isStreaming: run.isStreaming, error: run.error,
    sendError: refusal === 'send' ? run.error : null, retryError: refusal === 'retry' ? run.error : null, scrollIntent, sendMessage, cancel, cancelAndWait, retry,
    setMessages: setMessagesState, acknowledgeScroll }),
  [messages, conversationId, run.isStreaming, run.error, refusal, scrollIntent, sendMessage, cancel,
    cancelAndWait, retry, setMessagesState, acknowledgeScroll]);
}

function settleConversationDuplicate({ settlement, attemptRef, activeAssistantIdRef, setMessagesState }: {
  settlement: DuplicateRunSettlement;
  attemptRef: ConversationSession['attemptRef']; activeAssistantIdRef: ConversationSession['activeAssistantIdRef'];
  setMessagesState: ConversationSession['setMessagesState'];
}, _options = {}): void {
  const attempt = attemptRef.current;
  if (!attempt || attempt.assistantId !== settlement.attemptId) return;
  attempt.duplicate = true;
  attemptRef.current = null;
  activeAssistantIdRef.current = null;
  setMessagesState(previous => restoreDuplicateAttempt({ previous, attempt }));
}

function isPeerMessage(message: ChatMessage): boolean {
  return message.events?.some(event => event.kind === 'ext' && event.name === 'peer_message') === true;
}

/** One read at a time. `apply` decides what a loaded history changes; `settled` runs after each read. */
function savedHistoryReader({ session, apply }: {
  session: ConversationSession; apply: (saved: ChatMessage[], previous: ChatMessage[]) => ChatMessage[];
}, { settled }: { settled?: () => void } = {}) {
  const { options, setMessagesState } = session;
  let disposed = false, pending = false;
  const read = async (): Promise<void> => {
    if (pending) return;
    pending = true;
    try {
      const saved = await options.refreshSignal!.loadMessages();
      if (!disposed) setMessagesState(previous => apply(saved, previous));
    } catch (error) {
      if (!disposed) {
        const logger = options.report ?? createConsoleLogger({ prefix: '' });
        logger.error({ message: '[chat] conversation refresh failed' }, { error });
      }
    } finally {
      pending = false;
      if (!disposed) settled?.();
    }
  };
  return { read, isPending: () => pending, dispose: () => { disposed = true; } };
}

/** A host's announcement refreshes the whole saved history, whatever agent answers, also mid-turn. */
function subscribeHostHistory({ session }: { session: ConversationSession }, _options = {}): (() => void) | undefined {
  const source = session.options.refreshSignal;
  if (!source?.subscribe) return undefined;
  let announced = false;
  const reader = savedHistoryReader({ session, apply: (saved, previous) =>
    mergeSavedHistory({ previous, saved, own: ownTurns(session) }) },
  // A poll comes round again; an announcement does not, so one made during a read is read now.
  { settled: () => { if (announced) onChange(); } });
  const onChange = (): void => {
    announced = source.visibility.visibilityState === 'visible';
    if (!announced || reader.isPending()) return;
    announced = false;
    void reader.read();
  };
  const unsubscribe = source.subscribe({ onChange });
  return () => { reader.dispose(); unsubscribe(); };
}

function ownTurns({ ownTurnIds, activeAssistantIdRef, attemptRef }: ConversationSession): OwnTurns {
  return { ids: ownTurnIds, activeId: activeAssistantIdRef.current,
    replacedIds: new Set(attemptRef.current?.replaced.map(message => message.id)) };
}

function subscribeConversationRefresh({ session }: { session: ConversationSession }, _options = {}): (() => void) | undefined {
  const { options, run } = session;
  const source = options.refreshSignal;
  if (!source || run.isStreaming) return undefined;
  let peersOnly = false;
  let timer: ReturnType<typeof setTimeout>;
  const reader = savedHistoryReader({ session, apply: (saved, previous) => {
    if (!peersOnly) return mergeSavedHistory({ previous, saved, own: ownTurns(session) });
    // An older history snapshot must never overwrite local owner turns.
    const peers = saved.filter(isPeerMessage);
    if (!peers.length) return previous;
    const contents = new Map(previous.map(message => [message.id, message.content]));
    const changed = peers.filter(message => contents.get(message.id) !== message.content);
    return changed.length ? mergeSavedMessages({ previous, saved: changed }) : previous;
  } });
  const refresh = (mode: { peersOnly: boolean }) => {
    if (reader.isPending()) return;
    peersOnly = mode.peersOnly;
    void reader.read();
  };
  const schedule = () => {
    clearTimeout(timer);
    if (source.visibility.visibilityState === 'visible') timer = setTimeout(() => { refresh({ peersOnly: false }); }, 500);
  };
  // An idle CLI can receive messages while the tab stays focused.
  const receivesPeers = !options.agentId || options.agentId === 'claude';
  const poll = !receivesPeers || source.subscribe ? undefined : setInterval(() => {
    if (source.visibility.visibilityState === 'visible') refresh({ peersOnly: true });
  }, 5_000);
  const events: [EventTarget, string][] = [[source.visibility, 'visibilitychange'], [source.focus, 'focus']];
  for (const [target, event] of events) target.addEventListener(event, schedule);
  // Fence late reads after switch/unmount or a new local run, preserving local transcript updates.
  return () => { reader.dispose(); clearTimeout(timer); clearInterval(poll); for (const [target, event] of events) target.removeEventListener(event, schedule); };
}

function reattachConversation({ session, initialMessages }: {
  session: ConversationSession; initialMessages: ChatMessage[] | undefined;
}, _options = {}): void {
  // A peer may have appended text after the running assistant row while the tab was closed.
  const last = initialMessages?.findLast(message => !isPeerMessage(message));
  if (!last || last.role !== 'assistant') return;
  if (last.runId === undefined || last.runStatus === undefined) return;
  if (isTerminalRunStatus({ status: last.runStatus })) return;
  // Install ownership before subscribing; a transport can emit synchronously during reattachment.
  session.activeAssistantIdRef.current = last.id;
  session.ownTurnIds.add(last.id);
  const events = last.events ?? [];
  const needsPrefix = last.content.includes("```screen") && !events.some(event => event.kind === "text");
  void session.run.reattach(last.runId, needsPrefix ? [...events, { kind: "text", text: last.content }] : events);
}

/** Prefer the durable receipt and keep the first local fallback on repeated projections. */
function completionTime(receipt: number | undefined, saved: number | undefined): number {
  return receipt ?? saved ?? Date.now();
}

// A terminal receipt or a failed reattachment can carry an error without a status event.
// Retain it with this reply so a later send cannot erase or relabel the failure.
function replyEvents(message: ChatMessage, run: UseRunStreamResult) {
  const events = projectAcceptedInputEvents({ events: mergeRunEvents({ saved: message.events, incoming: run.events }, {}) });
  if (run.status !== 'error' || !run.error?.message) return events;
  if (events.some(event => event.kind === 'status' && (event.failure || event.code === 'run_terminal'))) return events;
  return [...events, { kind: 'status' as const, code: 'run_terminal', label: run.error.message }];
}

function projectConversationRun({ previous, assistantId, run }: {
  previous: ChatMessage[]; assistantId: string; run: UseRunStreamResult;
}, _options = {}): ChatMessage[] {
  return previous.map((message, index) => {
    if (message.id !== assistantId) return acceptPendingUserMessage({
      message, reply: previous[index + 1], assistantId, runId: run.runId,
    });
    let runStatus: ChatRunStatus;
    if (run.status === 'streaming') runStatus = 'running';
    else if (run.status === 'done') runStatus = 'succeeded';
    else if (run.status === 'error') runStatus = 'failed';
    else if (run.status === 'canceled') runStatus = 'canceled';
    else runStatus = message.runStatus!;
    const nextRunId = run.runId ?? message.runId;
    const events = replyEvents(message, run);
    return { ...message, ...(nextRunId !== undefined ? { runId: nextRunId } : {}), events,
      // Replayed completion prefixes cannot erase a saved interrupted segment.
      content: preserveAssistantContent({ saved: message.content, incoming: assistantContentFromEvents({ events }) }, {}),
      runStatus, ...(isTerminalRunStatus({ status: runStatus }) ? { endedAt: completionTime(run.endedAt, message.endedAt) } : {}),
    };
  });
}

function reconcileConversationRun({ session }: { session: ConversationSession }, _options = {}): void {
  const { run, activeAssistantIdRef, setMessagesState, setScrollIntent } = session;
  const assistantId = activeAssistantIdRef.current;
  if (!assistantId || run.status === 'duplicate') return;
  setMessagesState(previous => projectConversationRun({ previous, assistantId, run }));
  setScrollIntent(true);
}

function acceptedSendInputs({ sendOptions, userMessage }: { sendOptions: SendMessageOptions; userMessage: ChatMessage }, _optional = {}): AcceptedChatInput[] {
  return sendOptions.acceptedInputs ?? [
    { id: userMessage.id, text: userMessage.content, ...sendOptions.provenance, ...(userMessage.folders ? { folders: userMessage.folders } : {}) },
  ];
}

async function sendConversationMessage({ session, content, sendOptions }: {
  session: ConversationSession; content: string; sendOptions: SendMessageOptions;
}, _options = {}): Promise<void> {
  const { options, run, createMessageId, messagesRef, activeAssistantIdRef, attemptRef, setMessagesState, setScrollIntent, setRefusal } = session;
  if (options.turnReady === false) return;
  const occupied = new Set(messagesRef.current.map(message => message.id));
  const userMessage = nextUserMessage({ session, content, sendOptions, occupied });
  occupied.add(userMessage.id);
  sendOptions = correlatedSendOptions({ session, userMessage, sendOptions });
  session.refusedInputRef.current = null;
  const resolvedAgentId = sendOptions.agentId ?? options.agentId;
  const assistantMessage = pendingAssistantMessage({ id: availableMessageId(createMessageId(), occupied) }, { agentId: resolvedAgentId });
  const attempt: ConversationAttempt = { assistantId: assistantMessage.id, replaced: [], duplicate: false };
  attemptRef.current = attempt;
  activeAssistantIdRef.current = assistantMessage.id;
  session.ownTurnIds.add(userMessage.id).add(assistantMessage.id);
  setRefusal(null);
  const history = currentSendHistory({ previous: messagesRef.current, userMessage, sendOptions }, options);
  // Functional updates preserve a terminal reconciliation queued in this same commit.
  setMessagesState(previous => [...previous, userMessage, assistantMessage]);
  setScrollIntent(true);
  const accepted = await run.start(runStartInput({ userMessageId: userMessage.id, assistantMessageId: assistantMessage.id,
    history, conversationId: options.conversationId ?? null, sendOptions }, { agentId: resolvedAgentId }));
  if (!accepted && !attempt.duplicate) {
    // Retain the refusal reason beside the composer after its speculative bubbles are removed.
    setMessagesState(previous => previous.filter(message => message !== userMessage && message.id !== assistantMessage.id));
    if (attemptRef.current === attempt) {
      attemptRef.current = null;
      activeAssistantIdRef.current = null;
      session.refusedInputRef.current = userMessage;
      setRefusal('send');
    }
    return;
  }
  const inputs = acceptedSendInputs({ sendOptions, userMessage });
  setMessagesState(previous => previous.map(message => message === userMessage ? { ...message, inputPending: false } : message));
  sendOptions.onAccepted?.({ inputs });
}

function nextUserMessage({ session, content, sendOptions, occupied }: {
  session: ConversationSession; content: string; sendOptions: SendMessageOptions; occupied: ReadonlySet<string>;
}): ChatMessage {
  const refused = reusableRefusedInput({ session, content, sendOptions });
  if (refused && !occupied.has(refused.id)) return refused;
  const inputs = sendOptions.acceptedInputs;
  const requested = inputs?.length === 1 ? inputs[0]!.id : session.createMessageId();
  const userMessageId = availableMessageId(requested, occupied);
  return pendingUserMessage({ content, sendOptions, userMessageId }, session.options);
}

function currentSendHistory({ previous, userMessage, sendOptions }: {
  previous: ChatMessage[]; userMessage: ChatMessage; sendOptions: SendMessageOptions;
}, options: UserTextRedactionOptions): ChatMessage[] {
  if (sendOptions[preparedQueueText]) {
    return [...redactUserHistory({ history: previous }, options), userMessage];
  }
  return redactUserHistory({ history: [...previous, userMessage] }, options);
}

// Retry resends attachments and folders with the original user identity, including redaction.
function retrySendOptions({ priorUser, context }: { priorUser: ChatMessage; context: RunContext | undefined }, _optional = {}): SendMessageOptions {
  return {
    ...(priorUser.folders !== undefined ? { folders: priorUser.folders } : {}),
    ...(priorUser.attachments !== undefined ? { attachments: priorUser.attachments } : {}),
    ...(context === undefined ? {} : { context }),
  };
}

async function retryConversationMessage({ session, assistantMessageId }: {
  session: ConversationSession; assistantMessageId: string;
}, _options = {}): Promise<void> {
  const { options, run, createMessageId, messagesRef, activeAssistantIdRef, attemptRef, setMessagesState, setScrollIntent } = session;
  if (options.turnReady === false || run.isStreaming) return;
  const idx = messagesRef.current.findIndex(message => message.id === assistantMessageId);
  if (idx <= 0) return;
  const priorUser = messagesRef.current[idx - 1];
  if (!priorUser || priorUser.role !== 'user') return;
  const context = retryRequestContext({ session, userMessage: priorUser });
  const history = redactUserHistory({ history: messagesRef.current.slice(0, idx) }, options);
  // Each explicit Retry is a fresh reply/provider attempt; retain the replaced tail for duplicates
  // and for a refused start.
  const failedAgentId = messagesRef.current[idx]!.agentId;
  const occupied = new Set(messagesRef.current.map(message => message.id));
  const resetAssistant = pendingAssistantMessage({ id: availableMessageId(createMessageId(), occupied) }, { agentId: failedAgentId });
  const attempt: ConversationAttempt = { assistantId: resetAssistant.id, replaced: messagesRef.current.slice(idx), duplicate: false };
  attemptRef.current = attempt;
  activeAssistantIdRef.current = resetAssistant.id;
  session.ownTurnIds.add(priorUser.id).add(resetAssistant.id);
  session.setRefusal(null);
  setMessagesState(previous => {
    const at = previous.findIndex(message => message.id === assistantMessageId);
    return at < 0 ? [...history, resetAssistant] : [...previous.slice(0, at), resetAssistant];
  });
  setScrollIntent(true);
  const resolvedAgentId = resetAssistant.agentId ?? options.agentId;
  const sendOptions = retrySendOptions({ priorUser, context });
  const accepted = await run.start(runStartInput({ userMessageId: priorUser.id, assistantMessageId: resetAssistant.id,
    history, conversationId: options.conversationId ?? null, sendOptions }, { agentId: resolvedAgentId }));
  if (!accepted) restoreRefusedRetry(session, attempt);
}

function restoreRefusedRetry(session: ConversationSession, attempt: ConversationAttempt): void {
  if (session.attemptRef.current !== attempt) return;
  session.attemptRef.current = null;
  session.activeAssistantIdRef.current = null;
  session.setMessagesState(previous => previous.flatMap(message => message.id === attempt.assistantId ? attempt.replaced : [message]));
  session.setRefusal('retry');
}

async function cancelConversationAndWait({ session }: { session: ConversationSession }, _options = {}): Promise<void> {
  const { run, activeAssistantIdRef, setMessagesState } = session;
  const assistantId = activeAssistantIdRef.current;
  await run.cancelAndWait();
  const terminal = run.getTerminalOutcome?.();
  // Reservations can settle before React commits the terminal projection. Preserve that receipt.
  setMessagesState(previous => previous.map(message => {
    if (message.id !== assistantId || isTerminalRunStatus({ status: message.runStatus })) return message;
    const events = terminal ? mergeRunEvents({ saved: message.events, incoming: terminal.events }, {}) : message.events;
    return { ...message, ...cancellationOutcome(message, terminal),
      ...(events ? { events, content: preserveAssistantContent({ saved: message.content,
        incoming: assistantContentFromEvents({ events }) }, {}) } : {}),
    };
  }));
}

function cancellationOutcome(message: ChatMessage, terminal: ReturnType<NonNullable<UseRunStreamResult['getTerminalOutcome']>> | undefined) {
  return {
    runStatus: terminal?.status ?? 'canceled',
    endedAt: completionTime(terminal?.endedAt, message.endedAt),
    ...(terminal?.runId ? { runId: terminal.runId } : {}),
  } as const;
}

function sameStagedInput({ prior, sendOptions }: { prior: ChatMessage; sendOptions: SendMessageOptions }, _optional = {}): boolean {
  return JSON.stringify(prior.attachments ?? []) === JSON.stringify(sendOptions.attachments ?? [])
    && JSON.stringify(prior.folders ?? []) === JSON.stringify(sendOptions.folders ?? []);
}

/** Refused input keeps its V1 identity only when text and staged files still describe that input. */
function reusableRefusedInput({ session, content, sendOptions }: {
  session: ConversationSession; content: string; sendOptions: SendMessageOptions;
}, _options = {}): ChatMessage | null {
  const prior = session.refusedInputRef.current;
  if (!prior || sendOptions.acceptedInputs) return null;
  const redacted = redactUserMessage<ChatMessage>({ message: { ...prior, content } }, session.options).message;
  if (redacted.content !== prior.content) return null;
  if (!sameStagedInput({ prior, sendOptions }) || !sameInputProvenance(prior, sendOptions.provenance)) return null;
  return prior;
}

/** Keep host grants opaque and outside persisted rows, keyed by the existing original request ID. */
function correlatedSendOptions({ session, userMessage, sendOptions }: {
  session: ConversationSession; userMessage: ChatMessage; sendOptions: SendMessageOptions;
}, _options = {}): SendMessageOptions {
  const isRetry = session.refusedInputRef.current?.id === userMessage.id;
  const context = isRetry ? retryRequestContext({ session, userMessage }, { live: sendOptions.provenance }) : sendOptions.context;
  if (context !== undefined) session.requestContexts.set(userMessage.id, context);
  const { context: _previousContext, ...rest } = sendOptions;
  return { ...rest, ...(context === undefined ? {} : { context }) };
}

function sameInputProvenance(message: ChatMessage, next?: ChatInputProvenance): boolean {
  const prior = retryProvenance(message);
  return (prior.leadingCommandTyped === true) === (next?.leadingCommandTyped === true)
    && (prior.allTextOwn === true) === (next?.allTextOwn === true);
}

function retryProvenance(message: ChatMessage): ChatInputProvenance {
  const inputs = acceptedInputsFromMessages({ messages: [{ ...message, inputPending: false }] });
  if (!inputs.some(input => input.leadingCommandTyped !== undefined || input.allTextOwn !== undefined)) return {};
  return joinInputProvenance({ inputs });
}

/** A host resolver replaces cached authority, including an explicit absence after revocation. */
function retryRequestContext({ session, userMessage }: {
  session: ConversationSession; userMessage: ChatMessage;
}, { live }: { live?: ChatInputProvenance | undefined } = {}): RunContext | undefined {
  const userMessageId = userMessage.id;
  if (!session.options.resolveRetryContext) return session.requestContexts.get(userMessageId);
  const context = session.options.resolveRetryContext({ userMessageId, ...live }, {});
  if (context === undefined) session.requestContexts.delete(userMessageId);
  else session.requestContexts.set(userMessageId, context);
  return context;
}
