
import { decodeApiError } from '@jini-ai/protocol';
import { withErrorReference } from '../../core/error-reference.js';
import type { ChatMessage } from '../../core/messages.js';
import type { ChatTransport, RunHandlers, StartRunInput } from '../../core/transport.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

export interface DecodedSseFrame { readonly event: string | null; readonly data: string }
/** Structurally satisfied by the existing agent-runtime decodeSseStream; host binds it. */
export type SseDecoderPort = (args: { source: AsyncIterable<Uint8Array | string> }) => AsyncIterable<DecodedSseFrame>;
export interface HistoryTurn { readonly role: ChatMessage['role']; readonly content: string }
export interface FetchSseRequest {
  readonly endpoint: string;
  readonly agentId: string;
  readonly message: string;
  readonly history: readonly HistoryTurn[];
  readonly input: StartRunInput;
}
/** `canceled` marks an end frame that reports cancellation rather than failure. */
export type FetchSseFrameResult = { readonly event?: AgentEvent; readonly error?: Error; readonly done?: boolean; readonly canceled?: boolean };
/** How one run ended. `incomplete` means the stream closed without an end frame. */
export type FetchSseOutcome =
  | { readonly kind: 'completed' | 'canceled' | 'incomplete' }
  | { readonly kind: 'failed'; readonly error: Error };
export interface FetchSseTransportArgs {
  readonly endpoint: string;
  readonly agentId: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly ids: (args: Record<string, never>) => string;
  readonly decode: SseDecoderPort;
  readonly requestBuilder: (args: FetchSseRequest) => RequestInit;
  readonly frameMapper: (args: { frame: DecodedSseFrame }) => FetchSseFrameResult;
  readonly maxHistoryMessages: number;
  readonly maxHistoryMessageChars: number;
  readonly copy: {
    readonly noUserMessage: string;
    readonly missingBody: string;
    readonly requestFailed: (args: { status: number }) => string;
  };
}
export interface FetchSseTransportOptions {
  readonly createAbortController?: (args: Record<string, never>) => AbortController;
  readonly onLifecycle?: (args: { runId: string; phase: 'started' | 'settled' | 'error' | 'aborted' }) => void;
  /** Delivered exactly once per started run, after onDone. onError and onDone are unaffected. */
  readonly onSettled?: (args: { runId: string; outcome: FetchSseOutcome }) => void;
}
/** Default JSON wire request is an explicit host choice, never a hidden endpoint default. O(history). */
export function buildJsonChatRequest({ message, history }: FetchSseRequest): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, history }) };
}
/** Maps the text/error/end/directive JSON protocol with required directive vocabulary and copy. O(data). */
export function mapJsonChatSseFrame({ frame, directiveEventName, streamError, toolEvents = false }: {
  frame: DecodedSseFrame; directiveEventName: string; streamError: string;
  /** Also map `tool_use` and `tool_result` frames. Off by default; malformed ones are ignored. */
  toolEvents?: boolean;
}): FetchSseFrameResult {
  if (!frame.data) return {};
  const data: unknown = JSON.parse(frame.data);
  const obj = fieldsOf(data);
  switch (frame.event) {
    case 'text':
      if (typeof obj.delta !== 'string') throw new Error('Invalid text frame');
      return { event: { kind: 'text', text: obj.delta } };
    case 'error': return { error: streamFrameError(obj, streamError) };
    case 'end': return mapEndFrame(obj, streamError);
    default:
      if (frame.event === directiveEventName) return { event: { kind: 'ext', name: directiveEventName, data } };
      return toolEvents ? mapToolFrame(frame.event, obj) : {};
  }
}

/** A frame body that is not an object has no fields to read. */
function fieldsOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? data as Record<string, unknown> : {};
}

function mapToolFrame(name: string | null, obj: Record<string, unknown>): FetchSseFrameResult {
  if (name === 'tool_use') {
    const id = nonEmptyString(obj.id), tool = nonEmptyString(obj.name);
    return id && tool ? { event: { kind: 'tool_use', id, name: tool, input: obj.input ?? {} } } : {};
  }
  if (name === 'tool_result') {
    const toolUseId = nonEmptyString(obj.toolUseId);
    return toolUseId && typeof obj.content === 'string'
      ? { event: { kind: 'tool_result', toolUseId, content: obj.content, isError: obj.isError === true } } : {};
  }
  return {};
}
// 'error' is the reason the engine's model-provider streams give a failed turn.
const UNSUCCESSFUL_ENDS: ReadonlySet<unknown> = new Set(['failed', 'error', 'cancelled', 'canceled']);

/** An unsuccessful terminal frame can be the only failure notice a transport receives. */
export function resolveChatEndError({ status, message }: { status: unknown; message: string }): Error | undefined {
  return UNSUCCESSFUL_ENDS.has(status) ? new Error(message) : undefined;
}

function streamFrameError(frame: Record<string, unknown>, streamError: string): Error {
  return chatResponseError(frame, () => nonEmptyString(frame.message) ?? streamError);
}

function mapEndFrame(frame: Record<string, unknown>, streamError: string): FetchSseFrameResult {
  const status = frame.status ?? frame.reason;
  if (!UNSUCCESSFUL_ENDS.has(status)) return { done: true };
  const error = streamFrameError(frame, streamError);
  return status === 'cancelled' || status === 'canceled' ? { done: true, error, canceled: true } : { done: true, error };
}

const nonEmptyString = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
async function* responseChunks(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => { /* Already closed or aborted. */ }); };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    // Terminal frames should settle even when the upstream source never finishes canceling.
    cancel();
    reader.releaseLock();
  }
}
/**
 * Creates a cancellable, one-POST-per-run transport with no reattachable server state.
 * Uses the host-bound SSE decoder rather than implementing another parser. Every run
 * owns its controller, listeners and event log; cancellation and end settle once and
 * prevent late events. Input and cancelSignal aborts release readers/listeners, and frames after
 * end cannot mutate the settled reply. A later settlement clears an earlier pending directive.
 * Default request bytes retain the {message, history} wire shape; a host requestBuilder may carry
 * required agent identity differently. No browser module imports a Node-backed runtime barrel.
 * The returned positional methods implement the existing ChatTransport.
 * @complexity O(history + streamed bytes + emitted events); O(emitted events + decoder buffer) space.
 */
export function createFetchSseTransport(args: FetchSseTransportArgs, options: FetchSseTransportOptions = {}): ChatTransport {
  for (const limit of [args.maxHistoryMessages, args.maxHistoryMessageChars]) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('Invalid history limit');
  }
  if (!args.endpoint || !args.agentId) throw new Error('Endpoint and agent identity are required');
  const activeRuns = new Map<string, AbortController>();
  const observe = (runId: string, phase: RunPhase) => {
    try { options.onLifecycle?.({ runId, phase }); } catch { /* Telemetry cannot break a run. */ }
  };
  return {
    async startRun(input, handlers) {
      const latestIndex = latestUserIndex(input.history);
      const message = input.history[latestIndex]?.content;
      if (!message) throw new Error(args.copy.noUserMessage);
      const history = priorHistory({ history: input.history, latestIndex, maxMessages: args.maxHistoryMessages, maxChars: args.maxHistoryMessageChars });
      // Build before registering a run, so a synchronous host-builder failure leaks no state.
      const request = args.requestBuilder({ endpoint: args.endpoint, agentId: args.agentId, message, history, input });
      const runId = args.ids({});
      if (!runId || activeRuns.has(runId)) throw new Error('Run ID must be unique and nonempty');
      const controller = options.createAbortController?.({}) ?? new AbortController();
      activeRuns.set(runId, controller);
      const run = openRun({ controller, input, handlers },
        { observe: phase => observe(runId, phase), release: () => activeRuns.delete(runId),
          settle: outcome => { try { options.onSettled?.({ runId, outcome }); } catch { /* An observer cannot break a run. */ } } });
      void pumpRun({ run, args, request });
      return { runId };
    },
    async reattachRun(_runId, handlers) { handlers.onDone([]); },
    async fetchRunStatus() { return null; },
    async stopRun(runId) { activeRuns.get(runId)?.abort(); },
  };
}

type RunPhase = 'started' | 'settled' | 'error' | 'aborted';
/** One run's settle-once state: its controller, listeners and collected event log. */
interface ActiveRun {
  readonly controller: AbortController;
  readonly handlers: RunHandlers;
  readonly collected: AgentEvent[];
  isSettled(): boolean;
  reportedError(): boolean;
  /** Records the end frame, which decides the outcome when no error was reported. */
  ended(kind: 'completed' | 'canceled'): void;
  finish(): void;
  report(error: Error): void;
}

function latestUserIndex(history: readonly ChatMessage[]): number {
  let index = history.length - 1;
  while (index >= 0 && history[index]?.role !== 'user') index -= 1;
  return index;
}

/** Prior turns only (the latest user turn travels as `message`), non-empty, count- and char-bounded. */
function priorHistory({ history, latestIndex, maxMessages, maxChars }: {
  history: readonly ChatMessage[]; latestIndex: number; maxMessages: number; maxChars: number;
}): HistoryTurn[] {
  return (maxMessages === 0 ? [] : history.slice(Math.max(0, latestIndex - maxMessages), latestIndex))
    .filter(m => m.content.trim().length > 0)
    .map(m => ({ role: m.role, content: m.content.slice(0, maxChars) }));
}

/** Wires abort listeners and returns the settle-once handle; an already-aborted signal aborts at once. */
function openRun({ controller, input, handlers }: { controller: AbortController; input: StartRunInput; handlers: RunHandlers },
  { observe, release, settle }: { observe: (phase: RunPhase) => void; release: () => void; settle: (outcome: FetchSseOutcome) => void }): ActiveRun {
  const collected: AgentEvent[] = [];
  let settled = false;
  let failure: Error | undefined;
  let endKind: 'completed' | 'canceled' | undefined;
  // A cancellation end frame wins over its own error; otherwise an error wins, then the end frame, then an abort.
  const outcome = (): FetchSseOutcome => {
    if (endKind === 'canceled') return { kind: 'canceled' };
    if (failure) return { kind: 'failed', error: failure };
    if (endKind) return { kind: endKind };
    return { kind: controller.signal.aborted ? 'canceled' : 'incomplete' };
  };
  const signals = [input.signal, ...(input.cancelSignal ? [input.cancelSignal] : [])];
  const finish = () => {
    if (settled) return;
    settled = true;
    release();
    for (const signal of signals) signal.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', onAborted);
    observe('settled');
    const result = outcome();
    try { handlers.onDone([...collected]); } finally { settle(result); }
  };
  const onAborted = () => { observe('aborted'); finish(); };
  const abort = () => controller.abort();
  controller.signal.addEventListener('abort', onAborted, { once: true });
  for (const signal of signals) signal.addEventListener('abort', abort, { once: true });
  observe('started');
  if (signals.some(signal => signal.aborted)) abort();
  const report = (error: Error) => { failure = error; observe('error'); handlers.onError(error); };
  return { controller, handlers, collected, isSettled: () => settled, reportedError: () => failure !== undefined, ended: kind => { endKind = kind; }, finish, report };
}

/** Performs the POST and streams frames; always settles the run exactly once when it returns. */
async function pumpRun({ run, args, request }: { run: ActiveRun; args: FetchSseTransportArgs; request: RequestInit }): Promise<void> {
  try {
    if (run.isSettled()) return;
    // Taken off `args` first: a browser's `fetch` throws when called as a method of it.
    const { fetch: send } = args;
    const response = await send(args.endpoint, { ...request, signal: run.controller.signal });
    await deliverResponse({ run, args, response });
  } catch (error) {
    if (!run.isSettled() && !run.controller.signal.aborted) run.report(error instanceof Error ? error : new Error(String(error)));
  } finally { run.finish(); }
}

async function deliverResponse({ run, args, response }: { run: ActiveRun; args: FetchSseTransportArgs; response: Response }): Promise<void> {
  if (run.isSettled()) { try { await response.body?.cancel(); } catch { /* closed body */ } return undefined; }
  if (!response.ok) return reportHttpFailure({ run, response, requestFailed: args.copy.requestFailed });
  if (!response.body) throw new Error(args.copy.missingBody);
  for await (const frame of args.decode({ source: responseChunks(response.body, run.controller.signal) })) {
    if (run.isSettled() || !dispatchFrame({ run, result: args.frameMapper({ frame }) })) break;
  }
  return undefined;
}

async function reportHttpFailure({ run, response, requestFailed }: {
  run: ActiveRun; response: Response; requestFailed: FetchSseTransportArgs['copy']['requestFailed'];
}): Promise<void> {
  const body: unknown = await response.json().catch(() => null);
  if (run.isSettled()) return;
  run.report(chatResponseError(body, () => requestFailed({ status: response.status })));
}

// Keep the wire code for handlers while exposing only the message and incident reference.
function chatResponseError(body: unknown, fallback: () => string): Error {
  const { message, code, errorId } = decodeApiError({ body }, { fallbackMessage: '' });
  const error = new Error(withErrorReference({ message: nonEmptyString(message) ?? fallback(), errorId }));
  return code ? Object.assign(error, { code }) : error;
}

/** Delivers one mapped frame; returns false once the run is settled (by a handler or an end frame). */
function dispatchFrame({ run, result }: { run: ActiveRun; result: FetchSseFrameResult }): boolean {
  if (result.event) { run.collected.push(result.event); run.handlers.onEvent(result.event); }
  if (run.isSettled()) return false;
  // A failed end frame is a fallback for a server that did not already send an error.
  if (result.done) run.ended(result.canceled ? 'canceled' : 'completed');
  if (result.error && !(result.done && run.reportedError())) run.report(result.error);
  if (run.isSettled() || result.done) { run.finish(); return false; }
  return true;
}
