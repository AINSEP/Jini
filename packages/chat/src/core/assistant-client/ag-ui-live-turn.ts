import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { EventType, type AGUIEvent, type RunAgentInput } from '@ag-ui/core';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { createAgUiToAgentTranslationState, translateAgUiEventToAgentEvent } from '../ag-ui/event-reduction.js';
import { createAgUiFetchAgent } from './ag-ui-fetch-agent.js';
import { createAgUiBrowserDelivery, type AgUiBrowserDelivery, type AgUiBrowserDeliveryPorts,
  type AgUiBrowserDeliverySegment } from './ag-ui-browser-delivery.js';
import { createAgUiConfirmationSession, type AgUiConfirmationSession, type AgUiConfirmationSessionPorts,
  type AgUiConfirmationSegment } from './ag-ui-confirmation-session.js';
import { APPROVAL_CARD_REOPEN_TTL_MS, type AgUiApprovalCardAnswerer, type AgUiApprovalCardReopener } from '../ag-ui/approval-cards.js';

type LiveTurnHeaders = NonNullable<ConstructorParameters<typeof Headers>[0]>;
type Empty = Record<string, never>;
type ConfirmationPorts = Omit<AgUiConfirmationSessionPorts, 'resume' | 'onResumeError'>;
type BrowserPorts = Omit<AgUiBrowserDeliveryPorts, 'signal'>;

/** Private diagnostic data for a host classifier, never public copy or persisted transcript. */
export type AgUiLiveTurnFailure =
  | { readonly kind: 'request' | 'stream' | 'refusal'; readonly error: unknown }
  | { readonly kind: 'run'; readonly event: Extract<AGUIEvent, { type: EventType.RUN_ERROR }> }
  | { readonly kind: 'no-reply' | 'incomplete' | 'timeout' | 'invalid-interrupt' };

export interface AgUiLiveTurnResult {
  readonly outcome: 'finished' | 'failed' | 'stopped';
  /** Text only; a failed partial transcript must not be saved as a successful answer. */
  readonly events: readonly AgentEvent[];
  /** Live-only terminal result; host policy decides whether to release deferred page work. */
  readonly result?: unknown;
}

export interface AgUiLiveTurnPorts {
  readonly reporter?: Pick<ErrorReporter, "record">;
  /** Host owns optional-page fallback, attachment identity and admission policy. */
  readonly headers: (required: { signal: AbortSignal }, optional: Empty) => Promise<LiveTurnHeaders>;
  /** Host owns route, exact AG-UI Accept header, cookie/origin policy and credentials. */
  readonly request: (required: { input: RunAgentInput; headers: LiveTurnHeaders; signal: AbortSignal }, optional: Empty) => Promise<Response>;
  /** Parse/validate refusal details in the host; even a hanging parser is interruptible. */
  readonly refusal: (required: { response: Response; signal: AbortSignal }, optional: Empty) => Promise<unknown>;
  readonly onEvent: (required: { event: AgentEvent }, optional: Empty) => void;
  /** Must classify/redact diagnostics and translate public copy before displaying it. */
  readonly onFailure: (required: { failure: AgUiLiveTurnFailure }, optional: Empty) => void;
  readonly onDone: (required: AgUiLiveTurnResult, optional: Empty) => void;
  /** Snapshot original cancellation identity and retire page work BEFORE confirmation cancellation. */
  readonly onStop: (required: Empty, optional: Empty) => void;
}

export interface AgUiLiveTurnSegment {
  /** First HTTP acceptance report, independent of body completion; never retries a POST. */
  readonly accepted: Promise<boolean>;
  /** Segment delivery ends on EOF, pause, terminal or Stop. A pause leaves the logical turn live. */
  readonly completed: Promise<void>;
}

export interface AgUiLiveTurn {
  /** Attachment lifetime. This runner is for live, non-durable turns; abort means Stop. */
  readonly signal: AbortSignal;
  startSegment(required: { input: RunAgentInput }, optional?: Empty): AgUiLiveTurnSegment;
  answer(required: { interruptId: string; allow: boolean }, optional?: Empty): Promise<boolean>;
  stop(required: Empty, optional?: Empty): void;
}

interface Segment {
  readonly input: RunAgentInput;
  readonly controller: AbortController;
  readonly reportAccepted: (required: { accepted: boolean }) => void;
  readonly detach: (required: Empty) => void;
  readonly reduction: ReturnType<typeof createAgUiToAgentTranslationState>;
  browser?: AgUiBrowserDeliverySegment | undefined;
  confirmation?: AgUiConfirmationSegment | undefined;
  started: boolean;
  streaming: boolean;
  parked: boolean;
  closed: boolean;
}

interface State {
  readonly ports: AgUiLiveTurnPorts;
  readonly controller: AbortController;
  readonly attachment: AbortSignal;
  readonly idleTimeoutMs: number;
  readonly approvalTimeoutMs: number;
  readonly events: AgentEvent[];
  readonly runs: Set<string>;
  onAbort: () => void;
  settled: boolean;
  stopping: boolean;
  replied: boolean;
  threadId?: string;
  active?: Segment;
  browser?: AgUiBrowserDelivery;
  confirmation?: AgUiConfirmationSession & AgUiApprovalCardAnswerer & AgUiApprovalCardReopener;
  idle?: ReturnType<typeof setTimeout> | undefined;
  approval?: ReturnType<typeof setTimeout> | undefined;
  approvalRetryUntilMs?: number | undefined;
}

function closeSegment({ segment }: { segment: Segment }, _optional: Empty = {}): void {
  if (segment.closed) return;
  segment.closed = true;
  segment.reportAccepted({ accepted: false });
  segment.browser?.close({});
  segment.confirmation?.close({});
  segment.detach({});
  segment.controller.abort();
}

function releaseLiveTurn({ state }: { state: State }, _optional: Empty = {}): void {
  clearTimeout(state.idle);
  clearTimeout(state.approval);
  state.attachment.removeEventListener('abort', state.onAbort);
  if (state.active) closeSegment({ segment: state.active });
  state.confirmation?.dispose({});
  state.browser?.dispose({});
  state.controller.abort();
}

function settle({ state, failure, stopped = false, result }: {
  state: State; failure?: AgUiLiveTurnFailure; stopped?: boolean; result?: unknown;
}, _optional: Empty = {}): void {
  if (state.settled) return;
  // Latch and revoke before crossing any host callback, which can synchronously Stop again.
  state.settled = true;
  releaseLiveTurn({ state });
  const outcome = failure ? 'failed' : stopped ? 'stopped' : 'finished';
  try { if (failure) state.ports.onFailure({ failure }, {}); } finally {
    state.ports.onDone({ outcome, events: [...state.events], ...(result === undefined ? {} : { result }) }, {});
  }
}

function stop({ state, failure }: { state: State; failure?: AgUiLiveTurnFailure }, _optional: Empty = {}): void {
  if (state.settled || state.stopping) return;
  state.stopping = true;
  try { state.ports.onStop({}, {}); } finally {
    // Abort lets the confirmation's first-answer latch send one independent cancellation.
    // Final disposal afterwards must not steal an unanswered right from that abort listener.
    state.controller.abort();
    settle({ state, stopped: true, ...(failure ? { failure } : {}) });
  }
}

function armIdle({ state }: { state: State }, _optional: Empty = {}): void {
  if (state.settled || state.stopping) return;
  clearTimeout(state.idle);
  state.idle = setTimeout(() => stop({ state, failure: { kind: 'timeout' } }), state.idleTimeoutMs);
}

function approvalDeadline({ state, isCard }: { state: State; isCard: boolean }): void {
  if (isCard && state.approvalRetryUntilMs === undefined) {
    state.approvalRetryUntilMs = Date.now() + APPROVAL_CARD_REOPEN_TTL_MS;
    state.approval = setTimeout(() => stop({ state, failure: { kind: 'timeout' } }), APPROVAL_CARD_REOPEN_TTL_MS);
    if (state.confirmation?.expireCard({})) return;
  }
  stop({ state, failure: { kind: 'timeout' } });
}

function park({ state }: { state: State }, { isCard = false }: { isCard?: boolean } = {}): void {
  const segment = state.active;
  if (!segment || state.settled || state.stopping) return;
  segment.parked = true;
  clearTimeout(state.idle);
  clearTimeout(state.approval);
  const retryRemaining = state.approvalRetryUntilMs === undefined ? Infinity : state.approvalRetryUntilMs - Date.now();
  state.approval = setTimeout(() => approvalDeadline({ state, isCard }),
    Math.max(0, Math.min(state.approvalTimeoutMs, state.idleTimeoutMs, retryRemaining)));
  // Do this before showing the card: its callback may synchronously answer and open a resume.
  closeSegment({ segment });
}

/** Race host work even when its implementation ignores AbortSignal. The original promise always
 * has a rejection observer, so a late failure cannot escape into a later turn. */
async function untilAborted<T>({ signal, work }: {
  signal: AbortSignal; work: (required: Empty) => Promise<T>;
}, _optional: Empty = {}): Promise<T> {
  signal.throwIfAborted();
  let abort = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([stopped, Promise.resolve().then(() => {
    signal.throwIfAborted();
    return work({});
  })]); } finally { signal.removeEventListener('abort', abort); }
}

function cancelBody({ response }: { response: Response }, _optional: Empty = {}): void {
  void response.body?.cancel().catch(() => {});
}

async function request({ state, segment, input, signal }: {
  state: State; segment: Segment; input: RunAgentInput; signal: AbortSignal;
}, _optional: Empty = {}): Promise<Response> {
  const headers = await untilAborted({ signal, work: () => state.ports.headers({ signal }, {}) });
  signal.throwIfAborted();
  const response = await untilAborted({ signal, work: () => {
    const pending = state.ports.request({ input, headers, signal }, {});
    // A fetch port ignoring cancellation may still hand back an unread socket after Stop.
    void pending.then(late => { if (signal.aborted) cancelBody({ response: late }); }, () => {});
    return pending;
  } });
  if (signal.aborted) { cancelBody({ response }); signal.throwIfAborted(); }
  if (!response.ok) return refuse({ state, segment, response, signal });
  segment.streaming = true;
  clearTimeout(state.approval);
  state.approval = undefined;
  state.approvalRetryUntilMs = undefined;
  armIdle({ state });
  segment.reportAccepted({ accepted: true });
  return response;
}

async function refuse({ state, segment, response, signal }: {
  state: State; segment: Segment; response: Response; signal: AbortSignal;
}, _optional: Empty = {}): Promise<never> {
  let error: unknown;
  try { error = await untilAborted({ signal, work: () => state.ports.refusal({ response, signal }, {}) }); }
  catch (cause) { error = cause; }
  finally { cancelBody({ response }); }
  segment.reportAccepted({ accepted: false });
  if (!state.settled) settle({ state, failure: { kind: 'refusal', error } });
  // Settlement aborted this segment. Its rejection only stops the fetch agent reading the body.
  throw signal.reason;
}

function active({ state, segment }: { state: State; segment: Segment }, _optional: Empty = {}): boolean {
  return !state.settled && !state.stopping && state.active === segment && !segment.closed;
}

function matches({ segment, event }: {
  segment: Segment; event: { threadId: string; runId: string };
}, _optional: Empty = {}): boolean {
  return event.threadId === segment.input.threadId && event.runId === segment.input.runId;
}

function receiveText({ state, segment, event }: { state: State; segment: Segment; event: AGUIEvent }, _optional: Empty = {}): void {
  if (event.type !== EventType.TEXT_MESSAGE_CONTENT) return;
  // The shared reducer owns text semantics. No custom/tool/result data reaches this projection.
  for (const reduced of translateAgUiEventToAgentEvent({ event, state: segment.reduction })) {
    if (reduced.kind !== 'text') continue;
    if (reduced.text.trim()) state.replied = true;
    state.events.push(reduced);
    state.ports.onEvent({ event: reduced }, {});
  }
}

function observeLive({ state, segment, event }: {
  state: State; segment: Segment; event: AGUIEvent;
}, _optional: Empty = {}): boolean {
  // Both live bindings observe lifecycle frames; browser delivery always observes first.
  segment.browser?.observe({ event });
  const observation = segment.confirmation?.observe({ event });
  if (!active({ state, segment }) || observation === 'closed') return false;
  if (observation === 'invalid') {
    settle({ state, failure: { kind: 'invalid-interrupt' } });
    return false;
  }
  return true;
}

function finishEvent({ state, event }: {
  state: State; event: Extract<AGUIEvent, { type: EventType.RUN_FINISHED }>;
}, _optional: Empty = {}): void {
  if (event.outcome?.type === 'interrupt') { settle({ state, failure: { kind: 'invalid-interrupt' } }); return; }
  const failure: AgUiLiveTurnFailure | undefined = state.replied ? undefined : { kind: 'no-reply' };
  settle({ state, ...(failure ? { failure } : {}), result: event.result });
}

function receive({ state, segment, event }: {
  state: State; segment: Segment; event: AGUIEvent;
}, _optional: Empty = {}): void {
  if (!active({ state, segment })) return;
  if (!observeLive({ state, segment, event })) return;
  if (event.type === EventType.RUN_ERROR) { settle({ state, failure: { kind: 'run', event } }); return; }
  if (event.type === EventType.RUN_STARTED && matches({ segment, event })) segment.started = true;
  if (!segment.started) return;
  if (event.type === EventType.RUN_FINISHED && matches({ segment, event })) {
    finishEvent({ state, event });
    return;
  }
  receiveText({ state, segment, event });
}

async function deliverSegment({ state, segment }: { state: State; segment: Segment }, _optional: Empty = {}): Promise<void> {
  const agent = createAgUiFetchAgent({ request: required => request({ state, segment, ...required }) }, {
    abortController: segment.controller,
    reporter: state.ports.reporter,
    // Heartbeats and partial frames count as activity before framing or validation.
    onBytes: () => { if (active({ state, segment })) armIdle({ state }); },
  });
  try {
    await agent.run(segment.input).subscribe({
      next: event => receive({ state, segment, event }),
      error: error => {
        if (active({ state, segment })) settle({ state, failure: { kind: segment.streaming ? 'stream' : 'request', error } });
      },
      complete: () => { if (active({ state, segment })) settle({ state, failure: { kind: 'incomplete' } }); },
    });
  } finally { closeSegment({ segment }); }
}

function newSegment({ state, input, reportAccepted }: {
  state: State; input: RunAgentInput; reportAccepted: Segment['reportAccepted'];
}, _optional: Empty = {}): Segment {
  const controller = new AbortController();
  const abort = () => controller.abort();
  state.controller.signal.addEventListener('abort', abort, { once: true });
  return { input, reportAccepted, controller,
    detach: _required => state.controller.signal.removeEventListener('abort', abort),
    reduction: createAgUiToAgentTranslationState({ customEventNames: { usage: '', status: '', extensionPrefix: '' } }),
    started: false, streaming: false, parked: false, closed: false };
}

function canStartSegment({ state, input }: { state: State; input: RunAgentInput }, _optional: Empty = {}): boolean {
  if (state.settled || state.stopping || state.runs.has(input.runId)) return false;
  if (state.active && !state.active.parked) return false;
  return state.threadId === undefined || state.threadId === input.threadId;
}

function startSegment({ state, input }: { state: State; input: RunAgentInput }, _optional: Empty = {}): AgUiLiveTurnSegment {
  if (!canStartSegment({ state, input })) {
    return { accepted: Promise.resolve(false), completed: Promise.resolve() };
  }
  if (state.active) closeSegment({ segment: state.active });
  state.threadId = input.threadId;
  state.runs.add(input.runId);
  let report = (_value: boolean) => {};
  let reported = false;
  const accepted = new Promise<boolean>(resolve => { report = resolve; });
  const segment = newSegment({ state, input, reportAccepted: ({ accepted: value }) => {
    if (reported) return;
    reported = true;
    report(value);
  } });
  state.active = segment;
  segment.browser = state.browser?.beginSegment(input);
  segment.confirmation = state.confirmation?.beginSegment(input);
  // The original card deadline stays armed during resume header acquisition; starting a POST
  // cannot renew a human approval. HTTP acceptance switches back to ordinary byte-based idle.
  if (state.approval === undefined) armIdle({ state });
  return { accepted, completed: deliverSegment({ state, segment }) };
}

function bindLivePorts({ state, confirmation, browser }: {
  state: State; confirmation: ConfirmationPorts | undefined; browser: BrowserPorts | undefined;
}, _optional: Empty = {}): void {
  if (browser) state.browser = createAgUiBrowserDelivery({ ...browser, signal: state.controller.signal });
  if (!confirmation) return;
  const receiveCard = confirmation.onApprovalCard;
  state.confirmation = createAgUiConfirmationSession({ signal: state.controller.signal, ports: {
    ...confirmation,
    resume: ({ input }) => startSegment({ state, input }).accepted,
    onResumeError: ({ error }) => settle({ state, failure: { kind: 'request', error } }),
    onConfirmation: (required, optional) => {
      if (required.interrupt) park({ state });
      confirmation.onConfirmation(required, optional);
    },
    ...(receiveCard ? { onApprovalCard: (...[required, optional]: Parameters<typeof receiveCard>): void => {
      if (required.card) park({ state }, { isCard: true });
      receiveCard(required, optional);
    } } : {}),
  } });
}

function validateTimeouts({ idleTimeoutMs, approvalTimeoutMs }: {
  idleTimeoutMs: number; approvalTimeoutMs: number;
}, _optional: Empty = {}): void {
  for (const value of [idleTimeoutMs, approvalTimeoutMs]) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) {
      throw new RangeError('Live turn idle and approval timeouts must be positive timer-safe integer milliseconds');
    }
  }
}

/** One opt-in, non-durable logical turn across start and confirmation resumes. Hosts retain
 * request construction, identity, admission, safe copy and authorized page execution. Never feed
 * replay/history through this runner. Durable detach/recovery uses the canonical run bindings.
 */
export function createAgUiLiveTurn({ signal, ports, idleTimeoutMs, approvalTimeoutMs, confirmation, browser }: {
  signal: AbortSignal; ports: AgUiLiveTurnPorts; idleTimeoutMs: number; approvalTimeoutMs: number;
  confirmation?: ConfirmationPorts; browser?: BrowserPorts;
}, _optional: Empty = {}): AgUiLiveTurn & AgUiApprovalCardAnswerer & AgUiApprovalCardReopener {
  validateTimeouts({ idleTimeoutMs, approvalTimeoutMs });
  const state: State = { ports, attachment: signal, controller: new AbortController(), idleTimeoutMs,
    approvalTimeoutMs, events: [], runs: new Set(), settled: false, stopping: false, replied: false, onAbort: () => {} };
  bindLivePorts({ state, confirmation, browser });
  state.onAbort = () => stop({ state });
  signal.addEventListener('abort', state.onAbort, { once: true });
  if (signal.aborted) stop({ state });
  return {
    signal: state.controller.signal,
    startSegment: (required, _optional = {}) => startSegment({ state, ...required }),
    answer: (required, _optional = {}) => state.confirmation?.answer(required) ?? Promise.resolve(false),
    answerCard: (required, _optional = {}) => state.confirmation?.answerCard(required) ?? Promise.resolve(false),
    reopenCard: (required, _optional = {}) => state.confirmation?.reopenCard(required) ?? Promise.resolve({ status: 'unavailable' }),
    stop: (_required, _optional = {}) => stop({ state }),
  };
}
