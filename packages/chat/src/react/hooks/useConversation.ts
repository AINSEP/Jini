import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import { acceptedInputUserEvent, projectAcceptedInputEvents, type AcceptedChatInput } from '../../core/accepted-input.js';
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
import { restoreDuplicateAttempt, type ConversationAttempt } from './conversation-attempt.js';
import { useRunStream, type StartRunOptions, type UseRunStreamResult } from './useRunStream.js';

export interface UseConversationOptions extends UserTextRedactionOptions {
  report?: Pick<Logger, 'error'> | undefined;
  useRunStreamHook?: typeof useRunStream;
  transport: ChatTransport;
  initialMessages?: ChatMessage[];
  /** Optional host loader and browser ports, e.g. `{ loadMessages, visibility: document, focus: window }`; refresh stays passive. */
  refreshSignal?: { loadMessages: () => Promise<ChatMessage[]>; visibility: EventTarget & { readonly visibilityState: string }; focus: EventTarget };
  conversationId?: string | null;
  agentId?: string;
  /** Defaults to a `crypto.randomUUID()`-based id generator when available, else decimal entropy. */
  createMessageId?: () => string;
  random?: () => number;
}

export interface SendMessageOptions {
  /** Queue flushes reuse the input receipts recorded when they were queued. */
  acceptedInputs?: AcceptedChatInput[];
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
  /** Called by `<MessageList>` when the user manually scrolls up, so the next event doesn't yank them back down. */
  suppressScroll: () => void;
}

function defaultCreateMessageId({ random }: { random: () => number }, _options = {}): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `msg-${Date.now()}-${Math.floor(random() * Number.MAX_SAFE_INTEGER)}`;
}

function pendingUserMessage(
  { content, sendOptions, createMessageId }: { content: string; sendOptions: SendMessageOptions; createMessageId: () => string },
  options: UserTextRedactionOptions = {},
): ChatMessage {
  return redactUserMessage<ChatMessage>({ message: {
  id: sendOptions.acceptedInputs?.length === 1 ? sendOptions.acceptedInputs[0]!.id : createMessageId(),
  role: 'user',
  inputPending: true,
  ...(sendOptions.acceptedInputs ? { events: sendOptions.acceptedInputs.map(input => acceptedInputUserEvent({ input }, { receipt: 'accepted' })) } : {}),
  content,
  createdAt: Date.now(),
  ...(sendOptions.secretRedaction ? { secretRedaction: sendOptions.secretRedaction } : {}),
  ...(sendOptions.folders ? { folders: sendOptions.folders } : {}),
  ...(sendOptions.attachments ? { attachments: sendOptions.attachments } : {}),
} }, options).message;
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
  setMessagesState: Dispatch<SetStateAction<ChatMessage[]>>;
  setScrollIntent: Dispatch<SetStateAction<boolean>>;
  setSendRefused: Dispatch<SetStateAction<boolean>>;
}

export function useConversation(options: UseConversationOptions): UseConversationResult {
  const { transport, conversationId = null, useRunStreamHook = useRunStream } = options;
  const defaultMessageId = useCallback(() => defaultCreateMessageId({ random: options.random ?? Math.random }), [options.random]);
  const [messages, setMessagesState] = useState<ChatMessage[]>(() => redactUserHistory({ history: options.initialMessages ?? [] },
    { ...(options.redactUserText ? { redactUserText: options.redactUserText } : {}) }));
  const [scrollIntent, setScrollIntent] = useState(false);
  const [sendRefused, setSendRefused] = useState(false);
  const activeAssistantIdRef = useRef<string | null>(null);
  const attemptRef = useRef<ConversationAttempt | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const onDuplicate = useCallback((settlement: DuplicateRunSettlement) => settleConversationDuplicate({
    settlement, attemptRef, activeAssistantIdRef, setMessagesState,
  }), []);
  const run = useRunStreamHook({ transport }, { report: options.report, onDuplicate });
  const session: ConversationSession = { options, run, createMessageId: options.createMessageId ?? defaultMessageId,
    messagesRef, activeAssistantIdRef, attemptRef, setMessagesState, setScrollIntent, setSendRefused };
  const setMessages = useCallback<UseConversationResult['setMessages']>(updater => setMessagesState(updater), []);
  useEffect(() => subscribeConversationRefresh({ session }), [options.refreshSignal, run.isStreaming, options.report]);
  // Initial messages are read once. Hosts remount the pane on conversation switch.
  const initialMessagesRef = useRef(options.initialMessages);
  useEffect(() => { reattachConversation({ session, initialMessages: initialMessagesRef.current }); }, []);
  useEffect(() => { reconcileConversationRun({ session }); }, [run.events, run.status, run.runId]);
  const sendMessage = useCallback<UseConversationResult['sendMessage']>((content, sendOptions = {}) =>
    sendConversationMessage({ session, content, sendOptions }), [session]);
  const retry = useCallback((assistantMessageId: string) => retryConversationMessage({ session, assistantMessageId }), [session]);
  const cancel = useCallback(() => run.cancel(), [run]);
  const cancelAndWait = useCallback(() => cancelConversationAndWait({ session }), [run.cancelAndWait]);
  const acknowledgeScroll = useCallback(() => setScrollIntent(false), []);
  const suppressScroll = useCallback(() => setScrollIntent(false), []);
  return useMemo(() => ({ messages, conversationId, isStreaming: run.isStreaming, error: run.error,
    sendError: sendRefused ? run.error : null, scrollIntent, sendMessage, cancel, cancelAndWait, retry,
    setMessages, acknowledgeScroll, suppressScroll }),
  [messages, conversationId, run.isStreaming, run.error, sendRefused, scrollIntent, sendMessage, cancel,
    cancelAndWait, retry, setMessages, acknowledgeScroll, suppressScroll]);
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

function subscribeConversationRefresh({ session }: { session: ConversationSession }, _options = {}): (() => void) | undefined {
  const { options, run, setMessagesState } = session;
  const source = options.refreshSignal;
  if (!source || run.isStreaming) return undefined;
  let disposed = false, pending = false, timer: ReturnType<typeof setTimeout>;
  const refresh = async () => {
    if (pending) return;
    pending = true;
    try {
      const saved = await source.loadMessages();
      if (!disposed) setMessagesState(previous => mergeSavedMessages({ previous, saved }));
    } catch (error) {
      if (!disposed) {
        const logger = options.report ?? createConsoleLogger({ prefix: '' });
        logger.error({ message: '[chat] conversation refresh failed' }, { error });
      }
    } finally { pending = false; }
  };
  const schedule = () => {
    clearTimeout(timer);
    if (source.visibility.visibilityState === 'visible') timer = setTimeout(() => { void refresh(); }, 500);
  };
  const events: [EventTarget, string][] = [[source.visibility, 'visibilitychange'], [source.focus, 'focus']];
  for (const [target, event] of events) target.addEventListener(event, schedule);
  // Fence late reads after switch/unmount or a new local run, preserving local transcript updates.
  return () => { disposed = true; clearTimeout(timer); for (const [target, event] of events) target.removeEventListener(event, schedule); };
}

function reattachConversation({ session, initialMessages }: {
  session: ConversationSession; initialMessages: ChatMessage[] | undefined;
}, _options = {}): void {
  const last = initialMessages?.at(-1);
  if (!last || last.role !== 'assistant') return;
  if (last.runId === undefined || last.runStatus === undefined) return;
  if (isTerminalRunStatus({ status: last.runStatus })) return;
  // Install ownership before subscribing; a transport can emit synchronously during reattachment.
  session.activeAssistantIdRef.current = last.id;
  void session.run.reattach(last.runId, last.events);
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
    const events = projectAcceptedInputEvents({ events: mergeRunEvents({ saved: message.events, incoming: run.events }, {}) });
    return { ...message, ...(nextRunId !== undefined ? { runId: nextRunId } : {}), events,
      // Replayed completion prefixes cannot erase a saved interrupted segment.
      content: preserveAssistantContent({ saved: message.content, incoming: assistantContentFromEvents({ events }) }, {}),
      runStatus, ...(isTerminalRunStatus({ status: runStatus }) ? { endedAt: Date.now() } : {}),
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

async function sendConversationMessage({ session, content, sendOptions }: {
  session: ConversationSession; content: string; sendOptions: SendMessageOptions;
}, _options = {}): Promise<void> {
  const { options, run, createMessageId, messagesRef, activeAssistantIdRef, attemptRef, setMessagesState, setScrollIntent, setSendRefused } = session;
  const userMessage = pendingUserMessage({ content, sendOptions, createMessageId }, options);
  const resolvedAgentId = sendOptions.agentId ?? options.agentId;
  const assistantMessage = pendingAssistantMessage({ id: createMessageId() }, { agentId: resolvedAgentId });
  const attempt: ConversationAttempt = { assistantId: assistantMessage.id, replaced: [], duplicate: false };
  attemptRef.current = attempt;
  activeAssistantIdRef.current = assistantMessage.id;
  setSendRefused(false);
  const history = redactUserHistory({ history: [...messagesRef.current, userMessage] }, options);
  // Functional updates preserve a terminal reconciliation queued in this same commit.
  setMessagesState(previous => [...previous, userMessage, assistantMessage]);
  setScrollIntent(true);
  const accepted = await run.start(runStartInput({ userMessageId: userMessage.id, assistantMessageId: assistantMessage.id,
    history, conversationId: options.conversationId ?? null, sendOptions }, { agentId: resolvedAgentId }));
  if (!accepted && !attempt.duplicate) {
    // Retain the refusal reason beside the composer after its speculative bubbles are removed.
    setMessagesState(previous => previous.filter(message => message.id !== userMessage.id && message.id !== assistantMessage.id));
    setSendRefused(true);
    return;
  }
  const inputs = sendOptions.acceptedInputs ?? [{ id: userMessage.id, text: userMessage.content, ...(userMessage.folders ? { folders: userMessage.folders } : {}) }];
  setMessagesState(previous => previous.map(message => message.id === userMessage.id ? { ...message, inputPending: false } : message));
  sendOptions.onAccepted?.({ inputs });
}

async function retryConversationMessage({ session, assistantMessageId }: {
  session: ConversationSession; assistantMessageId: string;
}, _options = {}): Promise<void> {
  const { options, run, createMessageId, messagesRef, activeAssistantIdRef, attemptRef, setMessagesState, setScrollIntent } = session;
  const idx = messagesRef.current.findIndex(message => message.id === assistantMessageId);
  if (idx <= 0) return;
  const priorUser = messagesRef.current[idx - 1];
  if (!priorUser || priorUser.role !== 'user') return;
  const history = redactUserHistory({ history: messagesRef.current.slice(0, idx) }, options);
  // Each explicit Retry is a fresh reply/provider attempt; retain the replaced tail for duplicates.
  const failedAgentId = messagesRef.current[idx]!.agentId;
  const resetAssistant = pendingAssistantMessage({ id: createMessageId() }, { agentId: failedAgentId });
  attemptRef.current = { assistantId: resetAssistant.id, replaced: messagesRef.current.slice(idx), duplicate: false };
  activeAssistantIdRef.current = resetAssistant.id;
  setMessagesState(previous => {
    const at = previous.findIndex(message => message.id === assistantMessageId);
    return at < 0 ? [...history, resetAssistant] : [...previous.slice(0, at), resetAssistant];
  });
  setScrollIntent(true);
  const resolvedAgentId = resetAssistant.agentId ?? options.agentId;
  // Retry resends attachments and folders with the original user identity, including redaction.
  const sendOptions: SendMessageOptions = { ...(priorUser.folders !== undefined ? { folders: priorUser.folders } : {}),
    ...(priorUser.attachments !== undefined ? { attachments: priorUser.attachments } : {}) };
  await run.start(runStartInput({ userMessageId: priorUser.id, assistantMessageId: resetAssistant.id,
    history, conversationId: options.conversationId ?? null, sendOptions }, { agentId: resolvedAgentId }));
}

async function cancelConversationAndWait({ session }: { session: ConversationSession }, _options = {}): Promise<void> {
  const { run, activeAssistantIdRef, setMessagesState } = session;
  const assistantId = activeAssistantIdRef.current;
  await run.cancelAndWait();
  // Send now may replace ownership before React commits the terminal update; settle the captured row.
  setMessagesState(previous => previous.map(message => message.id === assistantId
    && !isTerminalRunStatus({ status: message.runStatus })
    ? { ...message, runStatus: 'canceled', endedAt: Date.now() } : message));
}

function mergeSavedMessages({ previous, saved }: { previous: ChatMessage[]; saved: ChatMessage[] }): ChatMessage[] {
  return [...new Map([...previous, ...saved].map(message => [message.id, message])).values()];
}
