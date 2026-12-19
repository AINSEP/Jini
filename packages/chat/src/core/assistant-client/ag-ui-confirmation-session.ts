import { EventType, type AGUIEvent, type RunAgentInput } from '@ag-ui/core';
import { createAgUiAnswerOnce, createAgUiResumeInput, readAgUiConfirmationInterrupt,
  type AgUiConfirmationInterrupt } from './ag-ui-approval-relay.js';
import { readApprovalCardAnswer, readApprovalCardInterrupt, readApprovalCardRequest, type AgUiApprovalCardAnswerer,
  type AgUiApprovalCardReopener, type ApprovalCardAnswer, type ApprovalCardReopenResult, type ApprovalCardRequest } from '../ag-ui/approval-cards.js';

type Empty = Record<string, never>;
type Decision = 'allow' | 'deny' | 'cancelled' | ApprovalCardAnswer;
type SegmentIds = Pick<RunAgentInput, 'threadId' | 'runId'>;

export interface AgUiConfirmationSessionPorts {
  readonly mintId: (required: Empty, optional: Empty) => string;
  /** Start a segment on the SAME logical turn; report HTTP acceptance, not stream completion.
   * The host owns refusals, public copy, identity, headers, abort and the fetch agent subscription. */
  readonly resume: (required: { input: RunAgentInput }, optional: Empty) => Promise<boolean>;
  /** Independent best-effort delivery: must not use the stopped attachment's aborted signal.
   * The host retains identity checks and expiry remains the server's fallback denial. */
  readonly cancel: (required: { input: RunAgentInput }, optional: Empty) => Promise<void>;
  /** Keep host card field bounds, challenge format and public presentation in the host. */
  readonly acceptConfirmation: (required: { interrupt: AgUiConfirmationInterrupt }, optional: Empty) => boolean;
  readonly onConfirmation: (required: { interrupt: AgUiConfirmationInterrupt | null }, optional: Empty) => void;
  /** Opt-in card admission and a live-only view. Neither callback decides for the user. */
  readonly acceptApprovalCard?: (required: { card: ApprovalCardRequest }, optional: Empty) => boolean;
  readonly onApprovalCard?: (required: { card: ApprovalCardRequest | null }, optional: Empty) => void;
  /** Authenticated human transport for a fresh answer right on the same parked call. */
  readonly requestApprovalCardReopen?: (required: {
    cardId: string; threadId: string; parentRunId: string; signal: AbortSignal;
  }, optional: Empty) => Promise<ApprovalCardReopenResult>;
  readonly onApprovalCardExpired?: (required: { card: ApprovalCardRequest }, optional: Empty) => void;
  /** Report/settle a thrown resume failure using host-safe copy. A false acceptance is already
   * reported by the host's HTTP refusal path and does not call this hook a second time. */
  readonly onResumeError: (required: { error: unknown }, optional: Empty) => void;
}

export type AgUiConfirmationObservation = 'pass' | 'parked' | 'invalid' | 'closed';

export interface AgUiConfirmationSegment {
  /** Live SDK-validated events only, before transcript reduction. A parked interrupt consumes its
   * terminal; invalid requires host failure/settlement, and closed consumes all late events. */
  observe(required: { event: AGUIEvent }, optional?: Empty): AgUiConfirmationObservation;
  /** EOF/disconnect revokes callbacks but preserves an already parked answer right. */
  close(required: Empty, optional?: Empty): void;
}

export interface AgUiConfirmationSession {
  beginSegment(required: SegmentIds, optional?: Empty): AgUiConfirmationSegment;
  answer(required: { interruptId: string; allow: boolean }, optional?: Empty): Promise<boolean>;
  /** Keep an opted-in card visible after its answer deadline. */
  expireCard(required: Empty, optional?: Empty): boolean;
  /** Stop/unmount competes for the pending interrupt with the same first-answer latch as clicks. */
  stop(required: Empty, optional?: Empty): void;
  /** Final settlement revokes live rights without posting cancellation. */
  dispose(required: Empty, optional?: Empty): void;
}

interface SegmentState extends SegmentIds { started: boolean; closed: boolean }
interface ParkedConfirmation {
  readonly interrupt: AgUiConfirmationInterrupt;
  readonly card?: ApprovalCardRequest;
  readonly answer: ReturnType<typeof createAgUiAnswerOnce<Decision, boolean>>;
  claimed: boolean;
  expired: boolean;
  reopening: boolean;
  retried: boolean;
}
interface SessionState {
  readonly signal: AbortSignal;
  readonly ports: AgUiConfirmationSessionPorts;
  readonly seen: Set<string>;
  onAbort: () => void;
  disposed: boolean;
  segment?: SegmentState;
  pending?: ParkedConfirmation | undefined;
}

function clearPending({ state }: { state: SessionState }, _optional: Empty = {}): void {
  const pending = state.pending;
  if (!pending) return;
  state.pending = undefined;
  if (pending.card) state.ports.onApprovalCard?.({ card: null }, {});
  else state.ports.onConfirmation({ interrupt: null }, {});
}

function dispose({ state }: { state: SessionState }, _optional: Empty = {}): void {
  if (state.disposed) return;
  state.disposed = true;
  state.signal.removeEventListener('abort', state.onAbort);
  if (state.segment) state.segment.closed = true;
  state.seen.clear();
  clearPending({ state });
}

function stop({ state }: { state: SessionState }, _optional: Empty = {}): void {
  const pending = state.pending;
  try { dispose({ state }); } finally {
    // Disposal must precede host I/O; the parked latch survives just long enough to select
    // cancellation. An allow/deny already in flight keeps its original choice.
    void pending?.answer.answer({ choice: 'cancelled' }).catch(() => {});
  }
}

function resumeInput({ state, pending, decision }: {
  state: SessionState; pending: ParkedConfirmation; decision: Decision;
}, _optional: Empty = {}): RunAgentInput {
  const { threadId, parentRunId, interruptId } = pending.interrupt;
  const input = createAgUiResumeInput({ threadId, parentRunId, interruptId, decision,
    runId: state.ports.mintId({}, {}) });
  return pending.card ? { ...input, forwardedProps: {} } : input;
}

function reportFailure({ state, pending, decision, error }: {
  state: SessionState; pending: ParkedConfirmation; decision: Decision; error: unknown;
}, _optional: Empty = {}): void {
  // Detached cards cannot report into a newer turn, and cancellation is best effort only.
  if (decision === 'cancelled' || state.disposed || state.pending !== pending) return;
  dispose({ state });
  state.ports.onResumeError({ error }, {});
}

async function submit({ state, pending, decision }: {
  state: SessionState; pending: ParkedConfirmation; decision: Decision;
}, _optional: Empty = {}): Promise<boolean> {
  if (decision !== 'cancelled' && (state.disposed || state.pending !== pending)) return false;
  pending.claimed = true;
  try {
    const input = resumeInput({ state, pending, decision });
    if (decision === 'cancelled') {
      void state.ports.cancel({ input }, {}).catch(() => {});
      return false;
    }
    const accepted = await state.ports.resume({ input }, {});
    if (!accepted && state.pending === pending) dispose({ state });
    return accepted;
  } catch (error) {
    reportFailure({ state, pending, decision, error });
    return false;
  }
}

function park({ state, interrupt }: {
  state: SessionState; interrupt: AgUiConfirmationInterrupt;
}, { card, retried = false }: { card?: ApprovalCardRequest; retried?: boolean } = {}): void {
  const pending: ParkedConfirmation = { interrupt, claimed: false, expired: false, reopening: false, retried, ...(card ? { card } : {}),
    answer: createAgUiAnswerOnce<Decision, boolean>({
      submit: ({ choice }) => submit({ state, pending, decision: choice }),
    }) };
  state.pending = pending;
  state.seen.add(interrupt.interruptId);
  // Install the answer right before rendering: a host can synchronously Stop from this callback.
  if (card) state.ports.onApprovalCard?.({ card }, {});
  else state.ports.onConfirmation({ interrupt }, {});
}

function matches({ event, segment }: {
  event: SegmentIds; segment: SegmentState;
}, _optional: Empty = {}): boolean {
  return event.threadId === segment.threadId && event.runId === segment.runId;
}

function isSegmentClosed({ state, segment }: { state: SessionState; segment: SegmentState }, _optional: Empty = {}): boolean {
  return state.disposed || state.segment !== segment || segment.closed;
}

function observe({ state, segment, event }: {
  state: SessionState; segment: SegmentState; event: AGUIEvent;
}, _optional: Empty = {}): AgUiConfirmationObservation {
  if (isSegmentClosed({ state, segment })) return 'closed';
  if (event.type === EventType.RUN_STARTED && matches({ event, segment })) segment.started = true;
  if (event.type === EventType.RUN_ERROR) segment.closed = true;
  if (event.type !== EventType.RUN_FINISHED || !segment.started || !matches({ event, segment })) return 'pass';
  return observeFinish({ state, segment, event });
}

function observeFinish({ state, segment, event }: {
  state: SessionState; segment: SegmentState; event: Extract<AGUIEvent, { type: EventType.RUN_FINISHED }>;
}, _optional: Empty = {}): AgUiConfirmationObservation {
  segment.closed = true;
  if (event.outcome?.type !== 'interrupt') return 'pass';
  const card = readApprovalCardInterrupt({ interrupts: event.outcome.interrupts });
  if (card !== undefined) return observeCardFinish({ state, segment, card });
  const interrupt = readAgUiConfirmationInterrupt({ event });
  if (!interrupt || state.seen.has(interrupt.interruptId)) return 'invalid';
  if (!state.ports.acceptConfirmation({ interrupt }, {})) return 'invalid';
  if (state.disposed || state.segment !== segment) return 'closed';
  park({ state, interrupt });
  return 'parked';
}

function observeCardFinish({ state, segment, card }: {
  state: SessionState; segment: SegmentState; card: ApprovalCardRequest | null;
}): AgUiConfirmationObservation {
  if (!card || state.seen.has(card.id) || !state.ports.onApprovalCard) return 'invalid';
  if (!state.ports.acceptApprovalCard?.({ card }, {})) return 'invalid';
  if (state.disposed || state.segment !== segment) return 'closed';
  const interrupt = { threadId: segment.threadId, parentRunId: segment.runId, interruptId: card.id };
  park({ state, interrupt }, { card });
  return 'parked';
}

function answerCard({ state, cardId, answer }: Parameters<AgUiApprovalCardAnswerer['answerCard']>[0] & {
  state: SessionState;
}): Promise<boolean> {
  const pending = state.pending;
  if (state.disposed || !pending?.card || pending.card.id !== cardId || pending.expired) return Promise.resolve(false);
  const choice = readApprovalCardAnswer({ card: pending.card, payload: answer });
  return choice ? pending.answer.answer({ choice }) : Promise.resolve(false);
}

function expireCard({ state }: { state: SessionState }): boolean {
  const pending = state.pending;
  const notify = state.ports.onApprovalCardExpired;
  if (!pending?.card || pending.claimed || pending.retried || !notify || !state.ports.requestApprovalCardReopen) return false;
  pending.expired = true;
  notify({ card: pending.card }, {});
  return true;
}

function acceptFreshCard({ state, pending, fresh }: {
  state: SessionState; pending: ParkedConfirmation; fresh: ApprovalCardRequest;
}): ApprovalCardReopenResult {
  const card = readApprovalCardRequest({ value: fresh });
  if (!card || state.seen.has(card.id) || !state.ports.acceptApprovalCard?.({ card }, {})) return { status: 'unavailable' };
  if (state.pending !== pending || state.disposed) return { status: 'unavailable' };
  park({ state, interrupt: { ...pending.interrupt, interruptId: card.id } }, { card, retried: true });
  return { status: 'reopened', card };
}

async function reopenCard({ state, cardId }: { state: SessionState; cardId: string }): Promise<ApprovalCardReopenResult> {
  const pending = state.pending;
  const request = state.ports.requestApprovalCardReopen;
  if (!request || !pending?.expired || pending.card?.id !== cardId || pending.reopening) return { status: 'unavailable' };
  pending.reopening = true;
  try {
    const { threadId, parentRunId } = pending.interrupt;
    const result = await request({ threadId, parentRunId, cardId, signal: state.signal }, {});
    if (state.pending !== pending || state.disposed) return { status: 'unavailable' };
    return result.status === 'reopened' ? acceptFreshCard({ state, pending, fresh: result.card }) : result;
  } finally {
    pending.reopening = false;
  }
}

function beginSegment({ state, threadId, runId }: {
  state: SessionState; threadId: string; runId: string;
}, _optional: Empty = {}): AgUiConfirmationSegment {
  if (state.segment) state.segment.closed = true;
  // A replacement cannot carry an unanswered old card. Keep a claimed latch until the next
  // approval so duplicate clicks still share the first promise while resume opens its segment.
  if (!state.pending?.claimed) clearPending({ state });
  const segment: SegmentState = { threadId, runId, started: false, closed: state.disposed };
  state.segment = segment;
  return {
    observe({ event }, _optional = {}) { return observe({ state, segment, event }); },
    close(_required, _optional = {}): void { segment.closed = true; },
  };
}

/** One live confirmation session per logical turn. This is the challenge-addressed composition
 * for hosts without exchange metadata; durable admin exchange routing remains in the relay.
 * It never reads saved transcripts, posts a new turn, authorizes tools, or retries an answer.
 */
export function createAgUiConfirmationSession({ signal, ports }: {
  signal: AbortSignal; ports: AgUiConfirmationSessionPorts;
}, _optional: Empty = {}): AgUiConfirmationSession & AgUiApprovalCardAnswerer & AgUiApprovalCardReopener {
  const state: SessionState = { signal, ports, seen: new Set(), disposed: false, onAbort: () => {} };
  state.onAbort = () => stop({ state });
  signal.addEventListener('abort', state.onAbort, { once: true });
  if (signal.aborted) stop({ state });
  return {
    beginSegment({ threadId, runId }, _optional = {}) {
      // A full RunAgentInput also has state; only segment ids may cross into private session state.
      return beginSegment({ state, threadId, runId });
    },
    answer({ interruptId, allow }, _optional = {}): Promise<boolean> {
      const pending = state.pending;
      if (state.disposed || pending?.interrupt.interruptId !== interruptId || pending.card) return Promise.resolve(false);
      return pending.answer.answer({ choice: allow ? 'allow' : 'deny' });
    },
    answerCard: (required, _optional = {}) => answerCard({ state, ...required }),
    expireCard: () => expireCard({ state }),
    reopenCard: (required, _optional = {}) => reopenCard({ state, ...required }),
    stop(_required, _optional = {}): void { stop({ state }); },
    dispose(_required, _optional = {}): void { dispose({ state }); },
  };
}
