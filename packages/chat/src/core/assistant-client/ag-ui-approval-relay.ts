/** Live-only confirmation correlation for one logical turn across AG-UI delivery segments. */
import { EventType, type Interrupt, type RunAgentInput } from "@ag-ui/core";
import { EventSchemas } from "@ag-ui/core/schemas";
import type { RunHandlers } from "../transport.js";
import type { AgUiRunClient } from "./ag-ui-transport.js";
import type { McpUiToolCallHandler } from "@jini-ai/protocol/mcp-ui";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import { hasApprovalCardMarker, type ApprovalCardAnswer } from "../ag-ui/approval-cards.js";
import { carriesApprovalDeliveryUnknown } from "../ag-ui/approval-delivery.js";

/** For hosts that answer through their own path and receive the failure themselves. */
export { APPROVAL_DELIVERY_UNKNOWN_CODE, carriesApprovalDeliveryUnknown } from "../ag-ui/approval-delivery.js";

type Empty = Record<string, never>;
const EXCHANGE_ID_PARAM = "__exchangeId";
const MAX_RETIRED_EXCHANGES = 256;

export interface AgUiApprovalPoster {
  answersExchange(required: { exchangeId: string }, optional?: Empty): boolean;
  answer(required: { exchangeId: string; allow: boolean }, optional?: Empty): Promise<boolean>;
}

export interface AgUiApprovalRelay extends AgUiApprovalPoster {
  beginTurn(required: { threadId: string; handlers: RunHandlers; signal: AbortSignal; segmentRunId: string },
    optional?: { onStop?: () => void; cancelSignal?: AbortSignal; stopResume?: (runId: string) => void }): RunHandlers;
  observe(required: { threadId: string; event: unknown; input: RunAgentInput }, optional?: Empty): void;
  /** Revoke live answer rights and return the resume segment that also needs to stop. */
  release(required: { runId: string }, optional?: Empty): string | undefined;
}

interface ApprovalRelayLifecycle extends AgUiApprovalRelay {
  /** Bind the start ID that the underlying client actually acknowledged. */
  confirmStart(required: { segmentRunId: string; runId: string }, optional?: Empty): void;
  /** Bind a resume before subscribing, so Stop can reach a segment waiting for its first frame. */
  bindResume(required: { input: RunAgentInput }, optional?: Empty): void;
  /** Clear a rejected start without delivering a transcript or replacing a newer turn. */
  discard(required: { runId: string }, optional?: Empty): void;
}

export interface AgUiApprovalRelayPorts {
  resume: AgUiRunClient["resumeAgUiRun"];
  /** `maybeDelivered` is shown when the server cannot tell whether a verified answer arrived. */
  copy: { expired: string; unsent: string; maybeDelivered?: string };
  isAccepted(required: { runId: string }, optional: Empty): boolean;
}

export interface AgUiConfirmationInterrupt {
  threadId: string;
  parentRunId: string;
  interruptId: string;
  message?: string;
  exchangeId?: string;
}

function exchangeIdFor(entry: Interrupt): string | undefined {
  const raw = (entry.metadata as { exchangeId?: unknown } | null | undefined)?.exchangeId;
  return typeof raw === "string" && raw ? raw : undefined;
}

function findConfirmation(entries: readonly Interrupt[], requireExchange: boolean):
  Pick<AgUiConfirmationInterrupt, "interruptId" | "message" | "exchangeId"> | undefined {
  for (const entry of entries) {
    if (entry.reason !== "confirmation" || !entry.id) continue;
    const exchangeId = exchangeIdFor(entry);
    if (requireExchange && !exchangeId) continue;
    return { interruptId: entry.id, ...(entry.message === undefined ? {} : { message: entry.message }),
      ...(exchangeId ? { exchangeId } : {}) };
  }
  return undefined;
}

function parseRunFinishedEvent(event: unknown) {
  if ((event as { type?: unknown } | null)?.type !== EventType.RUN_FINISHED) return undefined;
  const parsed = EventSchemas.safeParse(event);
  return parsed.success && parsed.data.type === EventType.RUN_FINISHED ? parsed.data : undefined;
}

/** Read a validated confirmation from an AG-UI terminal, optionally requiring exchange metadata. */
export function readAgUiConfirmationInterrupt(
  { event }: { event: unknown }, { requireExchange = false }: { requireExchange?: boolean } = {},
): AgUiConfirmationInterrupt | undefined {
  const finished = parseRunFinishedEvent(event);
  if (finished?.outcome?.type !== "interrupt") return undefined;
  // The validator's type includes explicit undefined on optionals, unlike the generated wire type.
  const entries = finished.outcome.interrupts as Interrupt[];
  // A card is one answer right, never an ordinary exchange or a legacy boolean confirmation.
  if (entries.some(interrupt => hasApprovalCardMarker({ interrupt }))) return undefined;
  const approval = findConfirmation(entries, requireExchange);
  return approval ? { ...approval, threadId: finished.threadId, parentRunId: finished.runId } : undefined;
}

type ResumeDecision = "allow" | "deny" | "cancelled" | ApprovalCardAnswer;
function resumeEntry(interruptId: string, decision: ResumeDecision): NonNullable<RunAgentInput["resume"]>[number] {
  return decision === "cancelled" ? { interruptId, status: "cancelled" } : { interruptId, status: "resolved", payload: decision };
}

/** Address one paused run with a fresh segment ID and no history or tool registrations. */
export function createAgUiResumeInput(
  { threadId, runId, parentRunId, interruptId, decision }: {
    threadId: string; runId: string; parentRunId: string; interruptId: string; decision: ResumeDecision;
  },
  _optional: Empty = {},
): RunAgentInput {
  return { threadId, runId, parentRunId, state: null, messages: [], tools: [], context: [], resume: [resumeEntry(interruptId, decision)] };
}

interface AnswerOnce<Choice, Result> {
  answer(required: { choice: Choice }, optional?: Empty): Promise<Result>;
}

/** Record the first choice before invoking I/O and give every caller the same promise. */
export function createAgUiAnswerOnce<Choice, Result>(
  { submit }: { submit: (required: { choice: Choice }, optional: Empty) => Promise<Result> },
  _optional: Empty = {},
): AnswerOnce<Choice, Result> {
  let answer: Promise<Result> | undefined;
  return { answer({ choice }, _optional = {}): Promise<Result> {
    if (answer) return answer;
    let resolve!: (result: Promise<Result>) => void;
    let reject!: (error: unknown) => void;
    answer = new Promise((yes, no) => { resolve = yes; reject = no; });
    try { resolve(submit({ choice }, {})); } catch (error) { reject(error); }
    return answer;
  } };
}

type Refusal = { sent: false; reason: string; retryable?: true; mayHaveBeenDelivered?: true };
type ApprovalOutcome = { sent: true } | Refusal;
const MAYBE_DELIVERED = "Your answer may have been delivered. Check the conversation before answering again.";
type AnswerWithOutcome = (required: { exchangeId: string; allow: boolean }) => Promise<ApprovalOutcome> | undefined;
// Keep card-specific outcomes private while preserving the host-facing boolean poster contract.
const detailedAnswers = new WeakMap<AgUiApprovalPoster, AnswerWithOutcome>();

interface ParkedInterrupt {
  readonly exchangeId: string;
  readonly interruptId: string;
  readonly parentRunId: string;
  answer: AnswerOnce<boolean, ApprovalOutcome>;
  claimed: boolean;
}

interface LogicalTurn {
  readonly threadId: string;
  readonly handlers: RunHandlers;
  readonly signal: AbortSignal;
  readonly carried: AgentEvent[];
  readonly runIds: Set<string>;
  readonly exchangeIds: Set<string>;
  readonly cleanup: () => void;
  readonly onStop: () => void;
  canonicalRunId?: string;
  segmentRunId: string;
  pending?: ParkedInterrupt | undefined;
  heldDone: boolean;
  resumeRunId?: string;
  settled: boolean;
  stopped: boolean;
}

interface RelayState {
  ports: AgUiApprovalRelayPorts;
  turns: Map<string, LogicalTurn>;
  runs: Map<string, LogicalTurn>;
  exchanges: Map<string, { turn: LogicalTurn; parked: ParkedInterrupt }>;
  /** Remember only the ID and public refusal, never a turn or claim, after an answer right is gone. */
  retiredExchanges: Map<string, Refusal>;
}

function isExpiredResume(error: unknown): boolean {
  for (const current of causeChain(error)) {
    const status = (current as { status?: unknown }).status;
    if (status === 400 || /\bHTTP 400\b/.test(current.message)) return true;
  }
  return false;
}

function* causeChain(error: unknown): Generator<Error> {
  const visited = new Set<Error>();
  for (let current = error; current instanceof Error && !visited.has(current); current = current.cause) {
    visited.add(current);
    yield current;
  }
}

function isDeliveryUnknown(error: unknown): boolean {
  for (const current of causeChain(error)) if (carriesApprovalDeliveryUnknown({ value: current })) return true;
  return false;
}

function durable(state: RelayState, turn: LogicalTurn): boolean {
  return turn.canonicalRunId !== undefined && state.ports.isAccepted({ runId: turn.canonicalRunId }, {});
}

/** Keep a recent refusal window without retaining all the exchanges a relay has ever seen. */
function retireExchange(state: RelayState, exchangeId: string, refusal: Refusal): void {
  state.exchanges.delete(exchangeId);
  const recent = state.retiredExchanges;
  recent.set(exchangeId, refusal);
  if (recent.size > MAX_RETIRED_EXCHANGES) {
    const oldest = recent.keys().next().value;
    if (oldest !== undefined) recent.delete(oldest);
  }
}

function forgetTurn(state: RelayState, turn: LogicalTurn): void {
  turn.cleanup();
  if (state.turns.get(turn.threadId) === turn) state.turns.delete(turn.threadId);
  for (const id of turn.runIds) if (state.runs.get(id) === turn) state.runs.delete(id);
  for (const id of turn.exchangeIds) {
    if (state.exchanges.get(id)?.turn !== turn) continue;
    retireExchange(state, id, { sent: false, reason: state.ports.copy.unsent });
  }
  turn.runIds.clear();
  turn.exchangeIds.clear();
  turn.pending = undefined;
}

function settleTurn(state: RelayState, turn: LogicalTurn, final: AgentEvent[]): void {
  if (turn.settled) return;
  turn.settled = true;
  forgetTurn(state, turn);
  const events = [...turn.carried, ...final];
  const lastUsage = events.findLastIndex(event => event.kind === "usage");
  turn.handlers.onDone(events.filter((event, index) => event.kind !== "usage" || index === lastUsage));
}

function stopTurn(state: RelayState, turn: LogicalTurn): string | undefined {
  const resumeRunId = turn.resumeRunId;
  if (!turn.signal.aborted && !durable(state, turn)) turn.handlers.onTurnState?.("canceled");
  turn.stopped = true;
  turn.onStop();
  forgetTurn(state, turn);
  if (turn.heldDone) settleTurn(state, turn, []);
  return resumeRunId;
}

function segmentHandlers(state: RelayState, turn: LogicalTurn): RunHandlers {
  const live = (): boolean => !turn.settled && !turn.stopped;
  return {
    onTurnState(status) { if (live()) turn.handlers.onTurnState?.(status); },
    // Stop is intent for a durable run. Its saved terminal can still arrive afterward.
    onTerminal(event) { if (!turn.signal.aborted && !turn.settled) turn.handlers.onTerminal?.(event); },
    ...(turn.handlers.onCheckpoint ? { onCheckpoint: (message): void => { if (!turn.settled) turn.handlers.onCheckpoint?.(message); } } : {}),
    ...(turn.handlers.onToolInputDelta ? { onToolInputDelta: (id, name, delta): void => {
      if (live()) turn.handlers.onToolInputDelta?.(id, name, delta);
    } } : {}),
    onEvent(event): void { if (live()) turn.handlers.onEvent(event); },
    onError(error): void { if (live()) turn.handlers.onError(error); },
    onDone(final): void {
      if (turn.settled) return;
      if (turn.pending && !durable(state, turn)) { turn.carried.push(...final); turn.heldDone = true; return; }
      settleTurn(state, turn, final);
    },
  };
}

const DURABLE_RESUME_SINK: RunHandlers = { onEvent: () => {}, onError: () => {}, onDone: () => {} };

/** End the answer right for good: no retry, and a repeat press gets this same refusal. */
function closeResume(state: RelayState, turn: LogicalTurn, parked: ParkedInterrupt, refusal: Refusal): Refusal {
  const owned = ownsParkedAnswer(turn, parked);
  retireExchange(state, parked.exchangeId, refusal);
  if (!owned) return refusal;
  turn.pending = undefined;
  // A delivered answer lets a durable run continue, and only its follower may report how it ends.
  if (!(refusal.mayHaveBeenDelivered && durable(state, turn))) turn.handlers.onError(new Error(refusal.reason));
  if (turn.heldDone) settleTurn(state, turn, []);
  return refusal;
}

function restoreParkedSegment(
  state: RelayState, turn: LogicalTurn, prior: { segmentRunId: string; resumeRunId: string | undefined },
): void {
  if (turn.segmentRunId !== prior.segmentRunId) {
    if (state.runs.get(turn.segmentRunId) === turn) state.runs.delete(turn.segmentRunId);
    turn.runIds.delete(turn.segmentRunId);
    turn.segmentRunId = prior.segmentRunId;
  }
  if (prior.resumeRunId === undefined) delete turn.resumeRunId;
  else turn.resumeRunId = prior.resumeRunId;
}

function ownsParkedAnswer(turn: LogicalTurn, parked: ParkedInterrupt): boolean {
  return !turn.stopped && !turn.settled && turn.pending === parked;
}

function acceptResumedSegment({ turn, parked, started, unsent }: {
  turn: LogicalTurn; parked: ParkedInterrupt; started: { runId: string }; unsent: Refusal;
}): ApprovalOutcome {
  if (turn.stopped) return unsent;
  if (!turn.settled && turn.pending === parked) turn.resumeRunId = started.runId;
  return { sent: true };
}

async function resumeParked(state: RelayState, turn: LogicalTurn, parked: ParkedInterrupt, allow: boolean): Promise<ApprovalOutcome> {
  const unsent = { sent: false, reason: state.ports.copy.unsent } as const;
  if (!ownsParkedAnswer(turn, parked)) return unsent;
  const prior = { segmentRunId: turn.segmentRunId, resumeRunId: turn.resumeRunId };
  parked.claimed = true;
  try {
    const started = await state.ports.resume({
      input: { history: [], signal: turn.signal, conversationId: turn.threadId },
      handlers: durable(state, turn) ? DURABLE_RESUME_SINK : segmentHandlers(state, turn),
      threadId: turn.threadId, parentRunId: parked.parentRunId, resume: [resumeEntry(parked.interruptId, allow ? "allow" : "deny")],
    }, {});
    return acceptResumedSegment({ turn, parked, started, unsent });
  } catch (error) {
    parked.claimed = false;
    return failedResume(state, turn, parked, prior, error);
  }
}

function failedResume(
  state: RelayState, turn: LogicalTurn, parked: ParkedInterrupt,
  prior: Parameters<typeof restoreParkedSegment>[2], error: unknown,
): Refusal {
  const unsent = { sent: false, reason: state.ports.copy.unsent } as const;
  const owned = ownsParkedAnswer(turn, parked);
  if (owned) restoreParkedSegment(state, turn, prior);
  // Even an abandoned turn must not call a possibly delivered answer "not sent".
  if (isDeliveryUnknown(error)) {
    const reason = state.ports.copy.maybeDelivered ?? MAYBE_DELIVERED;
    return closeResume(state, turn, parked, { sent: false, reason, mayHaveBeenDelivered: true });
  }
  if (!owned) return unsent;
  if (isExpiredResume(error)) return closeResume(state, turn, parked, { sent: false, reason: state.ports.copy.expired });
  // The card owns this failure. The logical turn and its answer right remain open for retry.
  return { ...unsent, retryable: true };
}

function parkedAnswer(state: RelayState, turn: LogicalTurn, readParked: () => ParkedInterrupt): AnswerOnce<boolean, ApprovalOutcome> {
  return createAgUiAnswerOnce({ submit: async ({ choice }) => {
    const parked = readParked();
    const outcome = await resumeParked(state, turn, parked, choice);
    if (!outcome.sent && outcome.retryable) parked.answer = parkedAnswer(state, turn, readParked);
    return outcome;
  } });
}

function rememberRun(state: RelayState, turn: LogicalTurn, runId: string): void {
  turn.runIds.add(runId);
  state.runs.set(runId, turn);
}

function observedInterrupt(turn: LogicalTurn, event: unknown, input: RunAgentInput):
  (AgUiConfirmationInterrupt & { exchangeId: string }) | undefined {
  const interrupt = readAgUiConfirmationInterrupt({ event }, { requireExchange: true });
  if (!interrupt?.exchangeId || interrupt.threadId !== turn.threadId) return undefined;
  const expectedRunId = input.parentRunId ? input.runId : turn.canonicalRunId ?? input.runId;
  return interrupt.parentRunId === expectedRunId ? { ...interrupt, exchangeId: interrupt.exchangeId } : undefined;
}

function observeTurn(state: RelayState, turn: LogicalTurn, event: unknown, input: RunAgentInput): void {
  if (turn.segmentRunId !== input.runId || !turn.canonicalRunId) return;
  const pending = turn.pending;
  // A pre-start RUN_ERROR does not take ownership of the paused turn.
  if (pending?.claimed && input.parentRunId === pending.parentRunId
      && (event as { type?: unknown } | null)?.type !== EventType.RUN_ERROR) {
    turn.pending = undefined;
    turn.handlers.onTurnState?.("running");
  }
  const interrupt = observedInterrupt(turn, event, input);
  if (interrupt) parkInterrupt(state, turn, interrupt);
}

function parkInterrupt(
  state: RelayState, turn: LogicalTurn, interrupt: AgUiConfirmationInterrupt & { exchangeId: string },
): void {
  if (state.exchanges.has(interrupt.exchangeId) || state.retiredExchanges.has(interrupt.exchangeId)) return;
  const answer = parkedAnswer(state, turn, () => parked);
  const parked: ParkedInterrupt = { exchangeId: interrupt.exchangeId, interruptId: interrupt.interruptId,
    parentRunId: interrupt.parentRunId, claimed: false, answer };
  turn.pending = parked;
  turn.handlers.onTurnState?.("interrupted");
  turn.exchangeIds.add(interrupt.exchangeId);
  state.exchanges.set(interrupt.exchangeId, { turn, parked });
}

function beginTurn(
  { state, threadId, signal, handlers, segmentRunId }: Parameters<AgUiApprovalRelay["beginTurn"]>[0] & { state: RelayState },
  { onStop = () => {}, cancelSignal, stopResume }: NonNullable<Parameters<AgUiApprovalRelay["beginTurn"]>[1]>,
): RunHandlers {
  const old = state.turns.get(threadId);
  if (old) { old.settled = true; old.stopped = true; forgetTurn(state, old); }
  const detach = (): void => { stopTurn(state, turn); };
  const cancel = (): void => {
    const resumeRunId = stopTurn(state, turn);
    if (resumeRunId) stopResume?.(resumeRunId);
  };
  const cleanup = (): void => {
    signal.removeEventListener("abort", detach);
    cancelSignal?.removeEventListener("abort", cancel);
  };
  const turn: LogicalTurn = { threadId, signal, handlers, segmentRunId, onStop, carried: [], runIds: new Set(), exchangeIds: new Set(),
    cleanup, settled: false, stopped: false, heldDone: false };
  state.turns.set(threadId, turn);
  rememberRun(state, turn, segmentRunId);
  signal.addEventListener("abort", detach, { once: true });
  cancelSignal?.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) detach();
  else if (cancelSignal?.aborted) cancel();
  return segmentHandlers(state, turn);
}

/** Correlate live approval cards without storing them in the conversation transcript. */
export function createAgUiApprovalRelay(
  { ports }: { ports: AgUiApprovalRelayPorts }, _optional: Empty = {},
): ApprovalRelayLifecycle {
  const state: RelayState = { ports, turns: new Map(), runs: new Map(), exchanges: new Map(), retiredExchanges: new Map() };
  const answerWithOutcome: AnswerWithOutcome = ({ exchangeId, allow }) => {
    const live = state.exchanges.get(exchangeId);
    if (live) return live.parked.answer.answer({ choice: allow });
    const refusal = state.retiredExchanges.get(exchangeId);
    return refusal === undefined ? undefined : Promise.resolve(refusal);
  };
  const booleanAnswers = new WeakMap<Promise<ApprovalOutcome>, Promise<boolean>>();
  const relay: ApprovalRelayLifecycle = {
    beginTurn(required, optional = {}): RunHandlers { return beginTurn({ state, ...required }, optional); },
    answersExchange({ exchangeId }, _optional = {}): boolean { return state.exchanges.has(exchangeId); },
    answer(required, _optional = {}): Promise<boolean> {
      const outcome = answerWithOutcome(required);
      if (!outcome) return Promise.resolve(false);
      const cached = booleanAnswers.get(outcome);
      if (cached) return cached;
      const answer = outcome.then(result => result.sent);
      booleanAnswers.set(outcome, answer);
      return answer;
    },
    observe({ threadId, event, input }, _optional = {}): void {
      const turn = state.turns.get(threadId);
      if (turn) observeTurn(state, turn, event, input);
    },
    confirmStart({ segmentRunId, runId }, _optional = {}): void {
      const turn = state.runs.get(segmentRunId);
      if (!turn) return;
      turn.canonicalRunId = runId;
      rememberRun(state, turn, runId);
    },
    bindResume({ input }, _optional = {}): void {
      const turn = state.turns.get(input.threadId);
      if (!turn?.pending?.claimed || turn.pending.parentRunId !== input.parentRunId) return;
      turn.segmentRunId = input.runId;
      turn.resumeRunId = input.runId;
      rememberRun(state, turn, input.runId);
    },
    discard({ runId }, _optional = {}): void {
      const turn = state.runs.get(runId);
      if (!turn) return;
      turn.stopped = true;
      turn.settled = true;
      forgetTurn(state, turn);
    },
    release({ runId }, _optional = {}): string | undefined {
      const turn = state.runs.get(runId);
      return turn ? stopTurn(state, turn) : undefined;
    },
  };
  detailedAnswers.set(relay, answerWithOutcome);
  return relay;
}

/** Keep ordinary MCP-UI calls on their original route. An AG-UI exchange never uses that fallback. */
export function routeApprovalToolCall(
  { approvals, fallback, copy }: { approvals: AgUiApprovalPoster; fallback: McpUiToolCallHandler; copy: { sent: string; notSent: string } },
  _optional: Empty = {},
): McpUiToolCallHandler {
  return async (call) => {
    const exchangeId = call.arguments[EXCHANGE_ID_PARAM];
    if (typeof exchangeId !== "string") return fallback(call);
    const required = { exchangeId, allow: call.arguments.decision === "confirm" };
    const detailed = detailedAnswers.get(approvals)?.(required);
    if (detailed) {
      const outcome = await detailed;
      return { isError: !outcome.sent, content: [{ type: "text", text: outcome.sent ? copy.sent : outcome.reason }],
        ...(!outcome.sent && outcome.mayHaveBeenDelivered ? { structuredContent: { mayHaveBeenDelivered: true } } : {}) };
    }
    if (!approvals.answersExchange({ exchangeId }, {})) return fallback(call);
    const sent = await approvals.answer(required, {});
    return { isError: !sent, content: [{ type: "text", text: sent ? copy.sent : copy.notSent }] };
  };
}
