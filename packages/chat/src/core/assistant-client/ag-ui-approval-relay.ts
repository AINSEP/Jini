/** Live-only confirmation correlation for one logical turn across AG-UI delivery segments. */
import { EventType, type Interrupt, type RunAgentInput } from "@ag-ui/core";
import { EventSchemas } from "@ag-ui/core/schemas";
import type { RunHandlers } from "../transport.js";
import type { AgUiRunClient } from "./ag-ui-transport.js";
import type { McpUiToolCallHandler } from "@jini-ai/protocol/mcp-ui";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

type Empty = Record<string, never>;
const EXCHANGE_ID_PARAM = "__exchangeId";

export interface AgUiApprovalPoster {
  answersExchange(required: { exchangeId: string }, optional?: Empty): boolean;
  answer(required: { exchangeId: string; allow: boolean }, optional?: Empty): Promise<boolean>;
}

export interface AgUiApprovalRelay extends AgUiApprovalPoster {
  beginTurn(required: { threadId: string; handlers: RunHandlers; signal: AbortSignal },
    optional?: { segmentRunId?: string; onStop?: () => void; cancelSignal?: AbortSignal; stopResume?: (runId: string) => void }): RunHandlers;
  observe(required: { threadId: string; event: unknown; input: RunAgentInput }, optional?: Empty): void;
  bindRun(required: { threadId: string; runId: string }, optional?: Empty): void;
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
  copy: { expired: string; unsent: string };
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

/** Read a validated confirmation from an AG-UI terminal, optionally requiring exchange metadata. */
export function readAgUiConfirmationInterrupt(
  { event }: { event: unknown }, { requireExchange = false }: { requireExchange?: boolean } = {},
): AgUiConfirmationInterrupt | undefined {
  if ((event as { type?: unknown } | null)?.type !== EventType.RUN_FINISHED) return undefined;
  const parsed = EventSchemas.safeParse(event);
  if (!parsed.success || parsed.data.type !== EventType.RUN_FINISHED || parsed.data.outcome?.type !== "interrupt") return undefined;
  // The validator's type includes explicit undefined on optionals, unlike the generated wire type.
  const approval = findConfirmation(parsed.data.outcome.interrupts as Interrupt[], requireExchange);
  return approval ? { ...approval, threadId: parsed.data.threadId, parentRunId: parsed.data.runId } : undefined;
}

type ResumeDecision = "allow" | "deny" | "cancelled";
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

interface ParkedInterrupt {
  readonly interruptId: string;
  readonly parentRunId: string;
  readonly answer: AnswerOnce<boolean, boolean>;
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
  segmentRunId?: string | undefined;
  pending?: ParkedInterrupt | undefined;
  heldDone: boolean;
  resumeRunId?: string;
  settled: boolean;
  stopped: boolean;
  refused: boolean;
}

interface RelayState {
  ports: AgUiApprovalRelayPorts;
  turns: Map<string, LogicalTurn>;
  runs: Map<string, LogicalTurn>;
  exchanges: Map<string, { turn: LogicalTurn; parked: ParkedInterrupt }>;
}

function plainResumeFailure(error: unknown, copy: AgUiApprovalRelayPorts["copy"]): Error {
  const visited = new Set<Error>();
  for (let current = error; current instanceof Error && !visited.has(current); current = current.cause) {
    visited.add(current);
    const status = (current as { status?: unknown }).status;
    if (status === 400 || /\bHTTP 400\b/.test(current.message)) return new Error(copy.expired);
  }
  return new Error(copy.unsent);
}

function durable(state: RelayState, turn: LogicalTurn): boolean {
  return turn.canonicalRunId !== undefined && state.ports.isAccepted({ runId: turn.canonicalRunId }, {});
}

function forgetTurn(state: RelayState, turn: LogicalTurn): void {
  turn.cleanup();
  if (state.turns.get(turn.threadId) === turn) state.turns.delete(turn.threadId);
  for (const id of turn.runIds) if (state.runs.get(id) === turn) state.runs.delete(id);
  for (const id of turn.exchangeIds) if (state.exchanges.get(id)?.turn === turn) state.exchanges.delete(id);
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
  turn.stopped = true;
  turn.onStop();
  forgetTurn(state, turn);
  if (turn.heldDone) settleTurn(state, turn, []);
  return resumeRunId;
}

function segmentHandlers(state: RelayState, turn: LogicalTurn): RunHandlers {
  const live = (): boolean => !turn.settled && !turn.stopped;
  return {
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

function refuseResume(state: RelayState, turn: LogicalTurn, parked: ParkedInterrupt, error: unknown): void {
  if (turn.stopped || turn.settled || turn.refused) return;
  if (turn.pending === parked) turn.pending = undefined;
  turn.refused = true;
  turn.handlers.onError(plainResumeFailure(error, state.ports.copy));
  if (turn.heldDone) settleTurn(state, turn, []);
}

async function resumeParked(state: RelayState, turn: LogicalTurn, parked: ParkedInterrupt, allow: boolean): Promise<boolean> {
  if (turn.stopped || turn.settled) return false;
  parked.claimed = true;
  try {
    const started = await state.ports.resume({
      input: { history: [], signal: turn.signal, conversationId: turn.threadId },
      handlers: durable(state, turn) ? DURABLE_RESUME_SINK : segmentHandlers(state, turn),
      threadId: turn.threadId, parentRunId: parked.parentRunId, resume: [resumeEntry(parked.interruptId, allow ? "allow" : "deny")],
    }, {});
    if (turn.stopped) return false;
    if (!turn.settled && turn.pending === parked) turn.resumeRunId = started.runId;
    return true;
  } catch (error) {
    refuseResume(state, turn, parked, error);
    return false;
  }
}

function rememberRun(state: RelayState, turn: LogicalTurn, runId: string): void {
  turn.runIds.add(runId);
  state.runs.set(runId, turn);
}

function noteCanonicalRun(state: RelayState, turn: LogicalTurn, event: unknown, input: RunAgentInput): void {
  if (input.parentRunId || turn.segmentRunId !== undefined) return;
  const start = event as { type?: unknown; runId?: unknown } | null;
  if (start?.type !== EventType.RUN_STARTED || typeof start.runId !== "string") return;
  turn.canonicalRunId ??= start.runId;
  rememberRun(state, turn, turn.canonicalRunId);
}

function observedInterrupt(turn: LogicalTurn, event: unknown, input: RunAgentInput):
  (AgUiConfirmationInterrupt & { exchangeId: string }) | undefined {
  const interrupt = readAgUiConfirmationInterrupt({ event }, { requireExchange: true });
  if (!interrupt?.exchangeId || interrupt.threadId !== turn.threadId) return undefined;
  const expectedRunId = input.parentRunId ? input.runId : turn.canonicalRunId ?? input.runId;
  return interrupt.parentRunId === expectedRunId ? { ...interrupt, exchangeId: interrupt.exchangeId } : undefined;
}

function observeTurn(state: RelayState, turn: LogicalTurn, event: unknown, input: RunAgentInput): void {
  if (turn.segmentRunId !== undefined && (turn.segmentRunId !== input.runId || !turn.canonicalRunId)) return;
  noteCanonicalRun(state, turn, event, input);
  const pending = turn.pending;
  if (pending?.claimed && input.parentRunId === pending.parentRunId) turn.pending = undefined;
  const interrupt = observedInterrupt(turn, event, input);
  if (interrupt) parkInterrupt(state, turn, interrupt);
}

function parkInterrupt(
  state: RelayState, turn: LogicalTurn, interrupt: AgUiConfirmationInterrupt & { exchangeId: string },
): void {
  if (state.exchanges.has(interrupt.exchangeId)) return;
  const parked: ParkedInterrupt = { interruptId: interrupt.interruptId, parentRunId: interrupt.parentRunId, claimed: false,
    answer: createAgUiAnswerOnce<boolean, boolean>({ submit: ({ choice }) => resumeParked(state, turn, parked, choice) }) };
  turn.pending = parked;
  turn.exchangeIds.add(interrupt.exchangeId);
  state.exchanges.set(interrupt.exchangeId, { turn, parked });
}

function beginTurn(
  state: RelayState, { threadId, signal, handlers }: Parameters<AgUiApprovalRelay["beginTurn"]>[0],
  { segmentRunId, onStop = () => {}, cancelSignal, stopResume }: NonNullable<Parameters<AgUiApprovalRelay["beginTurn"]>[1]>,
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
    cleanup, settled: false, stopped: false, heldDone: false, refused: false };
  state.turns.set(threadId, turn);
  if (segmentRunId !== undefined) rememberRun(state, turn, segmentRunId);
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
  const state: RelayState = { ports, turns: new Map(), runs: new Map(), exchanges: new Map() };
  return {
    beginTurn(required, optional = {}): RunHandlers { return beginTurn(state, required, optional); },
    answersExchange({ exchangeId }, _optional = {}): boolean { return state.exchanges.has(exchangeId); },
    answer({ exchangeId, allow }, _optional = {}): Promise<boolean> {
      return state.exchanges.get(exchangeId)?.parked.answer.answer({ choice: allow }) ?? Promise.resolve(false);
    },
    observe({ threadId, event, input }, _optional = {}): void {
      const turn = state.turns.get(threadId);
      if (turn) observeTurn(state, turn, event, input);
    },
    bindRun({ threadId, runId }, _optional = {}): void {
      const turn = state.turns.get(threadId);
      if (turn) rememberRun(state, turn, runId);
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
}

/** Keep ordinary MCP-UI calls on their original route. Only a live exchange can resume AG-UI. */
export function routeApprovalToolCall(
  { approvals, fallback, copy }: { approvals: AgUiApprovalPoster; fallback: McpUiToolCallHandler; copy: { sent: string; notSent: string } },
  _optional: Empty = {},
): McpUiToolCallHandler {
  return async (call) => {
    const exchangeId = call.arguments[EXCHANGE_ID_PARAM];
    if (typeof exchangeId !== "string" || !approvals.answersExchange({ exchangeId }, {})) return fallback(call);
    const sent = await approvals.answer({ exchangeId, allow: call.arguments.decision === "confirm" }, {});
    return { isError: !sent, content: [{ type: "text", text: sent ? copy.sent : copy.notSent }] };
  };
}
