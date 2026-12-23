import { frontendBinding } from "./transport-prompt.js";
import { guardTerminalOutcome, segmentResult } from "./terminal-outcome.js";
import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
/**
 * @module assistant-transport-ag-ui
 * ADR-059: a host-injected official HttpAgent owns HTTP, SSE framing and event validation for a
 * projection of the same daemon lifecycle. No second run lifecycle or local SSE parser lives here.
 * HttpAgent.run returns a cold Observable: subscribe to start it, then resolve startAgUiRun on
 * the first notification, rather than await the Observable or wait for the whole run to finish.
 * Mid-stream abort arrives as RUN_ERROR{code:"abort"} on the normal event path and finishes cleanly.
 * Before headers, abort instead rejects fetch and reaches subscription.error; inspect the signal
 * there so an intentional stop cannot become a user-facing failure.
 */
import type { Message, RunAgentInput, RunStartedEvent } from "@ag-ui/core";
import { EventType } from "@ag-ui/core";
import { APPROVAL_DELIVERY_UNKNOWN_CODE, carriesApprovalDeliveryUnknown } from "../ag-ui/approval-delivery.js";
import { createAgUiApprovalRelay, type AgUiApprovalPoster, type AgUiApprovalRelayPorts } from "./ag-ui-approval-relay.js";
import { createAgUiToAgentTranslationState, translateAgUiEventToAgentEvent } from "../ag-ui/event-reduction.js";
import type { AgUiToAgentTranslationState } from "../ag-ui/event-reduction.js";
import type { AgUiEvent, CustomEventNames } from "../ag-ui/event-projection.js";
import type { ChatMessage } from "../messages.js";
import type { RunHandlers, StartRunInput } from "../transport.js";
import type { DurableRunBinding } from "./durable-run-subscription.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

import { AgUiFetchFailure, createAgUiFetchAgent } from "./ag-ui-fetch-agent.js";
export { createAgUiFetchAgent } from "./ag-ui-fetch-agent.js";
export type { AgUiFetchAgent } from "./ag-ui-fetch-agent.js";
export { createAgUiBrowserDelivery } from "./ag-ui-browser-delivery.js";
export type { AgUiBrowserDelivery, AgUiBrowserDeliveryPorts, AgUiBrowserDeliverySegment, AgUiBrowserInvocation } from "./ag-ui-browser-delivery.js";
export { createAgUiConfirmationSession } from "./ag-ui-confirmation-session.js";
export type { AgUiConfirmationSession, AgUiConfirmationSessionPorts, AgUiConfirmationSegment, AgUiConfirmationObservation } from "./ag-ui-confirmation-session.js";
export { createAgUiLiveTurn } from "./ag-ui-live-turn.js";
export type { AgUiLiveTurn, AgUiLiveTurnPorts, AgUiLiveTurnSegment, AgUiLiveTurnResult, AgUiLiveTurnFailure } from "./ag-ui-live-turn.js";

export interface AgUiClient {
 readonly abortController: AbortController;
 abortRun(): void;
 run(input: RunAgentInput): { subscribe(observer: { next: (event: unknown) => void; error: (error: unknown) => void; complete: () => void }): unknown };
}
export interface AgUiClientPorts {
  readonly reporter?: Pick<ErrorReporter, "record">;
 /** Observe the request and raw, SDK-validated frame before durable delivery drops it. */
 readonly observe?: (required: { threadId: string; event: unknown; input: RunAgentInput }, optional: Record<string, never>) => void;
 readonly onLiveEvent?: (required: { event: AgUiEvent }) => boolean;
 readonly endpoint: string; readonly runIdPrefix: string; readonly customEventNames: CustomEventNames;
 readonly mintId: (required: Record<string, never>, optional: Record<string, never>) => string;
 /** Override the default fetch agent for custom SDK/HTTP integration. */
 readonly fetch?: typeof fetch;
 /** Observe the raw default-agent fetch. A supplied SDK agent owns its own transport. */
 readonly trackFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch;
 readonly createAgent?: (required: { url: string; threadId: string }, optional: Record<string, never>) => AgUiClient;
 /** Opt-in: bind each start to the durable Local CLI lifecycle. Absent, behavior is unchanged. */
 readonly durableLocalCli?: AgUiDurableLocalCliBinding;
}

/** The prepared Local CLI start (`prepareLocalRunStart`): the same launch projection, agent
 *  selection, message identity and conversation binding the Local CLI acceptance sends. */
export interface LocalRunLaunch {
  readonly contextRef: Record<string, unknown>;
  readonly agentId?: string | undefined;
  readonly messageId?: string | undefined;
  readonly conversationId?: string | undefined;
}

/** The canonical durable run a host accepted for one AG-UI start. */
export interface AcceptedAgUiRun { readonly runId: string; readonly messageId: string; readonly conversationId: string }

/** Neutral host hooks that bind an AG-UI delivery segment to the durable chat lifecycle. The
 *  logical message is durable; the AG-UI stream only delivers part of it. */
export interface AgUiDurableLocalCliBinding {
  /** Project the prepared launch onto the wire request. `wire` keeps the client segment ID. */
  prepareRunInput(required: { input: StartRunInput; wire: RunAgentInput; launch: LocalRunLaunch }, optional?: Record<string, never>): RunAgentInput;
  /** Interpret the validated RUN_STARTED as an acceptance, or `undefined` when it carries none. */
  readAcceptedRun(required: { event: RunStartedEvent; input: RunAgentInput }, optional?: Record<string, never>): AcceptedAgUiRun | undefined;
  /** Follow the canonical run's saved checkpoints. `signal` is detach only, never Stop. */
  followAcceptedRun(required: AcceptedAgUiRun & { handlers: RunHandlers; signal: AbortSignal }, optional?: Record<string, never>): void;
  /** Explicit Stop of the canonical run. Called at most once per accepted run. */
  cancelAcceptedRun(required: AcceptedAgUiRun, optional?: Record<string, never>): Promise<void>;
  cancelPendingRun(required: { messageId: string; conversationId: string }, optional?: Record<string, never>): Promise<void>;
}

/** What `startAgUiRun` needs to bind a durable start: the prepared launch and the binding store. */
export interface AgUiDurableStart {
  readonly launch: LocalRunLaunch;
  readonly bindRun: (required: { runId: string; binding: DurableRunBinding }, optional: Record<string, never>) => void;
}
export interface AgUiEventContext {
  collected: AgentEvent[]; handlers: RunHandlers; state: AgUiToAgentTranslationState; finish: () => void;
}
export interface AgUiRunClient {
  isAgUiRunId(required: { runId: string }, optional?: Record<string, never>): boolean;
  handleAgUiEvent(required: { event: AgUiEvent; ctx: AgUiEventContext }, optional?: Record<string, never>): void;
  startAgUiRun(required: { input: StartRunInput; handlers: RunHandlers; durable?: AgUiDurableStart }, optional?: Record<string, never>): Promise<{ runId: string }>;
  resumeAgUiRun(required: { input: StartRunInput; handlers: RunHandlers; threadId: string; parentRunId: string; resume: NonNullable<RunAgentInput["resume"]> }, optional?: Record<string, never>): Promise<{ runId: string }>;
  reattachAgUiRun(required: { handlers: RunHandlers }, optional?: Record<string, never>): Promise<void>;
  fetchAgUiRunStatus(required: Record<string, never>, optional?: Record<string, never>): Promise<null>;
  stopAgUiRun(required: { runId: string }, optional?: Record<string, never>): Promise<void>;
  /** True for a canonical run ID this client accepted through its durable binding. */
  readonly durableLocalCli?: boolean;
  isAcceptedAgUiRun?(required: { runId: string }, optional?: Record<string, never>): boolean;
}
/** What one in-flight turn's start, subscription and single settle share. `agents` is the owning
 *  client's registry, so forgetting a turn is one step wherever it happens. */
interface AgUiRunTurn {
  readonly runId: string;
  readonly agent: AgUiClient;
  readonly signal: AbortSignal;
  readonly abort: () => void;
  readonly handlers: RunHandlers;
  readonly collected: AgentEvent[];
  readonly turns: Map<string, AgUiRunTurn>;
  settled: boolean;
  readonly durable?: DurableTurn;
}

/** One accepted canonical run: Stop through any route reaches `cancelAcceptedRun` once. */
interface AcceptedEntry { readonly accepted: AcceptedAgUiRun; cancel?: Promise<void> }

/** Durable-binding state of one turn. `accepted` flips once; afterwards the segment is delivery only. */
interface DurableTurn {
  readonly binding: AgUiDurableLocalCliBinding;
  readonly start: AgUiDurableStart;
  readonly acceptedRuns: Map<string, AcceptedEntry>;
  readonly cancelSignal: AbortSignal | undefined;
  readonly requestStop: () => void;
  stopRequested: boolean;
  pendingCancel?: Promise<void>;
  accepted?: AcceptedEntry;
}

function finishAgUiStream({ event, ctx, onLiveEvent }: {
  event: AgUiEvent; ctx: AgUiEventContext; onLiveEvent: AgUiClientPorts["onLiveEvent"] | undefined;
}, _optional = {}): void {
  if (event.type === EventType.RUN_FINISHED) onLiveEvent?.({ event });
  const error = streamFrameError(event);
  if (error) ctx.handlers.onError(error);
  ctx.finish();
}

// Fetch runs already open a fresh reply. Only later text messages need a separator;
// custom SDK clients retain their original complete wire projection.
function isInitialTextBoundary({ omitInitialTextBoundary, ctx, translated }: {
  omitInitialTextBoundary: boolean | undefined; ctx: AgUiEventContext; translated: AgentEvent;
}, _optional = {}): boolean {
  return Boolean(omitInitialTextBoundary && ctx.collected.length === 0
    && translated.kind === 'status' && translated.code === 'step_start');
}

/**
 * Dispatches one already-parsed AG-UI event. `HttpAgent` owns SSE framing and per-event zod
 * validation entirely, and hands us finished event objects. `RUN_ERROR` with `code: "abort"` is the
 * real package's own convention for a mid-stream abort (see module doc) — routed to `finish()`, not
 * `onError`. Every other event is reduced through {@link translateAgUiEventToAgentEvent} and
 * forwarded to both `collected` (the final transcript `onDone` receives) and `handlers.onEvent`
 * (live rendering).
 */
function handleAgUiEvent({ event, ctx, onLiveEvent, omitInitialTextBoundary }: {
  event: AgUiEvent; ctx: AgUiEventContext; onLiveEvent?: AgUiClientPorts["onLiveEvent"];
  omitInitialTextBoundary?: boolean;
}, _optional: Record<string, never> = {}): void {
  if (event.type === EventType.RUN_ERROR || event.type === EventType.RUN_FINISHED) {
    finishAgUiStream({ event, ctx, onLiveEvent });
    return;
  }
  if (onLiveEvent?.({ event })) return;
  for (const translated of translateAgUiEventToAgentEvent({ event, state: ctx.state }, {})) {
    if (isInitialTextBoundary({ omitInitialTextBoundary, ctx, translated })) continue;
    ctx.collected.push(translated);
    ctx.handlers.onEvent(translated);
  }
}

/** Every AG-UI message role requires an id; preserve ChatMessage.id across translation. */
function toAgUiMessage({ message }: { message: ChatMessage }, _optional: Record<string, never> = {}): Message {
  if (message.role === "user") return { id: message.id, role: "user", content: message.content };
  return { id: message.id, role: "assistant", content: message.content };
}

/** The request body of one turn. The daemon owns tool registrations, so `tools` stays empty; blank
 *  messages are left out because they carry nothing to answer. */
function toRunAgentInput(
  { input, runId, threadId }: { input: StartRunInput; runId: string; threadId: string },
  _optional: Record<string, never> = {},
): RunAgentInput {
  return {
    threadId,
    runId,
    state: null,
    messages: input.history.filter((message) => message.content.trim().length > 0).map((message) => toAgUiMessage({ message })),
    tools: [],
    context: [],
    forwardedProps: {
      ...frontendBinding({ input }),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.history.findLast(message => message.role === "user")?.secretRedaction?.secretRedacted ? { secretRedacted: true } : {}),
    },
  };
}

/** Drops the segment's registry entry so `stopAgUiRun` cannot reach a dead agent; an accepted
 *  follower keeps its signal listeners until completion or detach. Safe to repeat. */
function forgetRun({ turn }: { turn: AgUiRunTurn }, _optional: Record<string, never> = {}): void {
  turn.turns.delete(turn.runId);
  if (turn.durable?.accepted) return;
  turn.signal.removeEventListener("abort", turn.abort);
  turn.durable?.cancelSignal?.removeEventListener("abort", turn.durable.requestStop);
}

/** The one place a turn is finished: `onDone` receives the collected events exactly once, however
 *  many of RUN_FINISHED, an abort, a stream error and `complete` arrive. */
function settleRunOnce({ turn, error }: { turn: AgUiRunTurn; error?: Error }, _optional: Record<string, never> = {}): void {
  if (turn.settled) return;
  turn.settled = true;
  forgetRun({ turn });
  // An accepted turn's follower owns the one final transcript and usage.
  if (turn.durable?.accepted) return;
  // Error THEN finish: an errored Observable never calls `complete`, so without this the turn
  // is never settled and the events collected before the failure never reach `onDone`. Same
  // order as `subscribeToRun`'s `end` listener, so the run is still recorded as failed.
  if (error) turn.handlers.onError(error);
  turn.handlers.onDone(turn.collected);
}

/** Stop through the cancel signal or `stopAgUiRun` converges here: one cancel per accepted run. */
function cancelAcceptedOnce({ entry, binding }: { entry: AcceptedEntry; binding: AgUiDurableLocalCliBinding }, _optional: Record<string, never> = {}): Promise<void> {
  entry.cancel ??= binding.cancelAcceptedRun(entry.accepted, {});
  return entry.cancel;
}

/** Explicit Stop cancels the prepared message before acceptance and latches the result for the
 *  accepted run, so a Stop racing acceptance never leaves a run executing or launches it again. */
function requestDurableStop({ durable }: { durable: DurableTurn }, _optional: Record<string, never> = {}): void {
  if (durable.stopRequested) return;
  durable.stopRequested = true;
  if (durable.accepted) {
    void cancelAcceptedOnce({ entry: durable.accepted, binding: durable.binding }).catch(() => undefined);
    return;
  }
  const { messageId, conversationId } = durable.start.launch;
  if (messageId && conversationId) {
    durable.pendingCancel = durable.binding.cancelPendingRun({ messageId, conversationId }, {});
    void durable.pendingCancel.catch(() => undefined);
  }
}

/**
 * Hand an accepted segment to the canonical run. Acceptance precedes waiting: the binding is
 * persisted before start is reported, so a reload or Stop can always address the canonical run.
 * Saved projections replace replay: later segment frames are dropped and the follower renders the
 * one authoritative transcript, so neither view duplicates the other's deltas.
 */
function acceptDurableTurn(
  { turn, durable, event, runAgentInput }: { turn: AgUiRunTurn; durable: DurableTurn; event: RunStartedEvent; runAgentInput: RunAgentInput },
  _optional: Record<string, never> = {},
): AcceptedAgUiRun | undefined {
  const accepted = durable.binding.readAcceptedRun({ event, input: runAgentInput }, {});
  if (!accepted) return undefined;
  const entry: AcceptedEntry = { accepted, ...(durable.pendingCancel ? { cancel: durable.pendingCancel.catch(() => durable.binding.cancelAcceptedRun(accepted, {})) } : {}) };
  durable.accepted = entry;
  durable.acceptedRuns.set(accepted.runId, entry);
  durable.start.bindRun({ runId: accepted.runId, binding: { messageId: accepted.messageId, conversationId: accepted.conversationId } }, {});
  if (durable.stopRequested) void cancelAcceptedOnce({ entry, binding: durable.binding }).catch(() => undefined);
  durable.binding.followAcceptedRun({ ...accepted, handlers: { ...turn.handlers, onDone: (final) => {
    turn.handlers.onDone(final);
    durable.acceptedRuns.delete(accepted.runId);
    durable.cancelSignal?.removeEventListener("abort", durable.requestStop);
    turn.signal.removeEventListener("abort", turn.abort);
  } }, signal: turn.signal }, {});
  if (turn.signal.aborted) {
    durable.cancelSignal?.removeEventListener("abort", durable.requestStop);
    if (entry.cancel) void entry.cancel.finally(() => durable.acceptedRuns.delete(accepted.runId)).catch(() => undefined);
    else durable.acceptedRuns.delete(accepted.runId);
  }
  return accepted;
}

function isDurableSegmentEnd({ event }: { event: AgUiEvent }): boolean {
  return event.type === EventType.RUN_FINISHED || event.type === EventType.RUN_ERROR;
}

function observeAcceptedFrame(turn: AgUiRunTurn, ports: AgUiClientPorts, event: AgUiEvent, runId: string, threadId: string): void {
  if (event.type === EventType.RUN_FINISHED && event.outcome?.type === "interrupt"
      && event.runId === runId && event.threadId === threadId) {
    turn.handlers.onTurnState?.("interrupted");
  }
  ports.onLiveEvent?.({ event });
  if (isDurableSegmentEnd({ event })) settleRunOnce({ turn });
}

/** Durable mode settles start only on acceptance; returns the canonical ID once, else undefined. */
function durableStartEvent(
  { turn, event, runAgentInput, ports }: { turn: AgUiRunTurn; event: AgUiEvent; runAgentInput: RunAgentInput; ports: AgUiClientPorts },
  _optional: Record<string, never> = {},
): { accepted?: AcceptedAgUiRun; drop: boolean } {
  const durable = turn.durable;
  if (!durable) return { drop: false };
  if (durable.accepted) {
    observeAcceptedFrame(turn, ports, event, durable.accepted.accepted.runId, runAgentInput.threadId);
    return { drop: true };
  }
  if (event.type !== EventType.RUN_STARTED) return { drop: false };
  const accepted = acceptDurableTurn({ turn, durable, event, runAgentInput });
  if (accepted) ports.onLiveEvent?.({ event });
  return accepted ? { accepted, drop: true } : { drop: false };
}

function waitsForLaunchedRunStart({ turn, frame, runAgentInput }: { turn: AgUiRunTurn; frame: AgUiEvent; runAgentInput: RunAgentInput }): boolean {
  const launch = turn.durable?.start.launch;
  return !!(launch?.messageId && launch.conversationId && !(frame.type === EventType.RUN_STARTED && frame.runId === runAgentInput.runId));
}

const INTERRUPTED = "The assistant stopped before replying. Send your message again.";

interface SegmentSubscription {
  turn: AgUiRunTurn;
  runAgentInput: RunAgentInput;
  state: AgUiToAgentTranslationState;
  ports: AgUiClientPorts;
  onRejected?: (() => void) | undefined;
  onStarted?: ((runId: string) => void) | undefined;
}

function segmentAborted(turn: AgUiRunTurn): boolean {
  return turn.signal.aborted || turn.agent.abortController.signal.aborted;
}

/** Subscribe once. The start promise and the later delivery transcript settle independently. */
function subscribeRun(
  { turn, runAgentInput, state, ports, onRejected, onStarted }: SegmentSubscription,
  _optional: Record<string, never> = {},
): Promise<{ runId: string }> {
  return new Promise<{ runId: string }>((resolve, reject) => {
    let started = false;
    const noteStart = (runId: string): void => {
      started = true;
      onStarted?.(runId);
      resolve({ runId });
    };
    const finish = (error?: Error): void => {
      if (turn.settled) return;
      if (started) { settleRunOnce({ turn, ...(error ? { error } : {}) }); return; }
      turn.settled = true;
      forgetRun({ turn });
      onRejected?.();
      reject(error ?? new DOMException("Run cancelled", "AbortError"));
    };
    const failed = (error: unknown): void => {
      // runStreamError records an incident before finish can check settlement.
      if (turn.settled) return;
      finish(segmentAborted(turn) || turn.durable?.accepted ? undefined : runStreamError({ failure: error }, { reporter: ports.reporter }));
    };
    try {
      turn.agent.run(runAgentInput).subscribe({
        next: (frame): void => receiveFrame({ turn, runAgentInput, state, ports, frame, started, noteStart, finish }),
        error: failed,
        complete: (): void => { finish(segmentAborted(turn) || turn.durable?.accepted ? undefined : new Error(INTERRUPTED)); },
      });
    } catch (error) { failed(error); }
  });
}

function streamFrameError(frame: AgUiEvent): Error | undefined {
  if (frame.type !== EventType.RUN_ERROR || frame.code === "abort") return undefined;
  const error = new Error(frame.message || "AG-UI run failed");
  return carriesApprovalDeliveryUnknown({ value: frame }) ? Object.assign(error, { code: APPROVAL_DELIVERY_UNKNOWN_CODE }) : error;
}

function observeFrame(
  { turn, event, runAgentInput, ports }: { turn: AgUiRunTurn; event: AgUiEvent; runAgentInput: RunAgentInput; ports: AgUiClientPorts },
): ReturnType<typeof durableStartEvent> {
  ports.observe?.({ threadId: runAgentInput.threadId, event, input: runAgentInput }, {});
  return durableStartEvent({ turn, event, runAgentInput, ports });
}

/** A delivery-only turn has no saved row. Its validated, correlated wire outcome
 * is evidence. For a durable turn only the follower may report terminal state. */
function observeSegmentOutcome(turn: AgUiRunTurn, input: RunAgentInput, event: AgUiEvent): void {
  if (event.type === EventType.RUN_ERROR) {
    turn.handlers.onTurnState?.(event.code === "abort" ? "canceled" : "failed");
    return;
  }
  if (event.type !== EventType.RUN_FINISHED) return;
  if (!matchesSegment(input, event)) return;
  if (event.outcome?.type === "interrupt") { turn.handlers.onTurnState?.("interrupted"); return; }
  turn.handlers.onTurnState?.(segmentResult(event.result));
}

function matchesSegment(input: RunAgentInput, event: { threadId: string; runId: string }): boolean {
  return event.threadId === input.threadId && event.runId === input.runId;
}

function canceledBeforeFrame(turn: AgUiRunTurn, frame: AgUiEvent): boolean {
  // A late start still needs to be observed so the accepted run can be canceled.
  return turn.signal.aborted && frame.type !== EventType.RUN_STARTED;
}

function receiveFrame(
  { turn, runAgentInput, state, ports, frame: raw, started, noteStart, finish }: SegmentSubscription & {
    frame: unknown; started: boolean; noteStart: (id: string) => void; finish: (error?: Error) => void;
  },
): void {
  if (turn.settled) return;
  const frame = raw as AgUiEvent;
  if (canceledBeforeFrame(turn, frame)) { finish(); return; }
  const step = observeFrame({ turn, event: frame, runAgentInput, ports });
  if (step.accepted) noteStart(step.accepted.runId);
  if (step.drop) return;
  if (segmentAborted(turn)) { finish(); return; }
  if (started) observeSegmentOutcome(turn, runAgentInput, frame);
  const error = streamFrameError(frame);
  if (error) { finish(error); return; }
  if (!started) {
    if (waitsForLaunchedRunStart({ turn, frame, runAgentInput })) return;
    noteStart(turn.runId);
  }
  handleAgUiEvent({ event: frame, onLiveEvent: ports.onLiveEvent, omitInitialTextBoundary: ports.createAgent === undefined,
    ctx: { collected: turn.collected, handlers: turn.handlers, state, finish } });
}

function runStreamError({ failure }: { failure: unknown }, { reporter }: { reporter?: Pick<ErrorReporter, 'record'> | undefined } = {}): Error {
  if (failure instanceof AgUiFetchFailure) return failure;
  const message = recordFailureCopy({ error: failure, step: "Read assistant response", operation: "chat.stream",
    message: "The assistant connection stopped. Send the message again." }, { reporter });
  const status = failure instanceof Error && "status" in failure && typeof failure.status === "number" ? failure.status : undefined;
  // The public copy replaces the private failure, but its status and delivery code must survive.
  if (status === undefined && !carriesApprovalDeliveryUnknown({ value: failure })) return new Error(message);
  return new AgUiFetchFailure({ message, status }, { source: failure });
}

type ResumeRequest = Pick<Parameters<AgUiRunClient["resumeAgUiRun"]>[0], "threadId" | "parentRunId" | "resume">;
type SegmentHook = (required: { wire: RunAgentInput; input: StartRunInput; handlers: RunHandlers }) =>
  { handlers: RunHandlers; reject?: () => void; started?: (runId: string) => void };

async function startRun(
  { ports, turns, input, handlers, resume, durable: start, acceptedRuns }: {
    ports: AgUiClientPorts; turns: Map<string, AgUiRunTurn>; input: StartRunInput; handlers: RunHandlers;
    resume?: ResumeRequest; durable?: AgUiDurableStart | undefined; acceptedRuns: Map<string, AcceptedEntry>;
  },
  { prepare }: { prepare?: SegmentHook } = {},
): Promise<{ runId: string }> {
  const runId = `${ports.runIdPrefix}${ports.mintId({}, {})}`;
  const threadId = resume?.threadId ?? input.conversationId ?? ports.mintId({}, {});
  const agent = createRunAgent({ ports, threadId });
  if (input.signal.aborted) throw new DOMException("Run cancelled", "AbortError");
  const durable = ports.durableLocalCli && start ? durableTurn({ binding: ports.durableLocalCli, start, acceptedRuns, input }) : undefined;
  const wire = requestBody({ input, runId, threadId, resume, durable });
  return subscribeSegment({ ports, turns, runId, agent, input, handlers, durable, wire }, { prepare });
}

/** Let the host wrap this segment's handlers, register the turn, then subscribe. */
function subscribeSegment(
  { ports, turns, runId, agent, input, handlers, durable, wire }: {
    ports: AgUiClientPorts; turns: Map<string, AgUiRunTurn>; runId: string; agent: AgUiClient;
    input: StartRunInput; handlers: RunHandlers; durable: DurableTurn | undefined; wire: RunAgentInput;
  },
  { prepare }: { prepare?: SegmentHook | undefined },
): Promise<{ runId: string }> {
  const segment = prepare?.({ wire, input, handlers });
  const turn = attachTurn({ turns, runId, agent, signal: input.signal, handlers: segment?.handlers ?? handlers, durable });
  const state = createAgUiToAgentTranslationState({ customEventNames: ports.customEventNames }, {});
  return subscribeRun({ turn, runAgentInput: wire, state, ports, onRejected: segment?.reject, onStarted: segment?.started });
}

function attachTurn(
  { turns, runId, agent, signal, handlers, durable }: {
    turns: Map<string, AgUiRunTurn>; runId: string; agent: AgUiClient; signal: AbortSignal; handlers: RunHandlers;
    durable: DurableTurn | undefined;
  },
): AgUiRunTurn {
  const abort = (): void => {
    agent.abortRun();
    if (!durable?.accepted) return;
    const entry = durable.accepted;
    durable.cancelSignal?.removeEventListener("abort", durable.requestStop);
    if (entry.cancel) void entry.cancel.finally(() => durable.acceptedRuns.delete(entry.accepted.runId)).catch(() => undefined);
    else durable.acceptedRuns.delete(entry.accepted.runId);
  };
  signal.addEventListener("abort", abort, { once: true });
  const turn: AgUiRunTurn = { runId, agent, signal, abort, handlers,
    collected: [], turns, settled: false, ...(durable ? { durable } : {}) };
  turns.set(runId, turn);
  if (durable) listenForDurableStop(durable);
  return turn;
}

/** The wire request: the delivery segment's own body, projected by the durable binding when present. */
function requestBody(
  { input, runId, threadId, resume, durable }: { input: StartRunInput; runId: string; threadId: string; resume: { parentRunId: string; resume: NonNullable<RunAgentInput["resume"]> } | undefined; durable: DurableTurn | undefined },
  _optional: Record<string, never> = {},
): RunAgentInput {
  const wire: RunAgentInput = { ...toRunAgentInput({ input, runId, threadId }), ...(resume ? { parentRunId: resume.parentRunId, resume: resume.resume } : {}) };
  return durable ? durable.binding.prepareRunInput({ input, wire, launch: durable.start.launch }, {}) : wire;
}

/** Durable state for one start. Only the explicit cancel signal is Stop; the detach signal (`signal`)
 *  aborts the delivery segment, because aborting a delivery segment on unload is not Stop. */
function durableTurn(
  { binding, start, acceptedRuns, input }: { binding: AgUiDurableLocalCliBinding; start: AgUiDurableStart; acceptedRuns: Map<string, AcceptedEntry>; input: StartRunInput },
  _optional: Record<string, never> = {},
): DurableTurn {
  const durable: DurableTurn = { binding, start, acceptedRuns, cancelSignal: input.cancelSignal, stopRequested: false, requestStop: () => requestDurableStop({ durable }) };
  return durable;
}

function listenForDurableStop(durable: DurableTurn): void {
  const { cancelSignal, requestStop } = durable;
  if (cancelSignal?.aborted) requestStop();
  else cancelSignal?.addEventListener("abort", requestStop, { once: true });
}

/** No server-side run record exists on this path (module doc) — a reload has already discarded the
 *  original `fetch()`'s response body, so there is nothing to resume. Same honest "already over"
 *  answer `assistant-transport.ts`'s BYOK branch gives for the identical situation. */
async function reattachAgUiRun({ handlers }: { handlers: RunHandlers }, _optional: Record<string, never> = {}): Promise<void> {
  handlers.onDone([]);
}

/** Same reasoning as {@link reattachAgUiRun} — no server-side run record to fetch status for. */
async function fetchAgUiRunStatus(_required: Record<string, never>, _optional: Record<string, never> = {}): Promise<null> {
  return null;
}

/** Default to validated fetch streaming while keeping HTTP and SDK construction injectable. */
function createRunAgent(
  { ports, threadId }: { ports: AgUiClientPorts; threadId: string }, _optional = {},
): AgUiClient {
  if (ports.createAgent) return ports.createAgent({ url: ports.endpoint, threadId }, {});
  const request = ports.fetch ?? globalThis.fetch;
  return createAgUiFetchAgent({ request: ({ input, signal }) => request(ports.endpoint, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(input),
  }).then(async response => {
    if (!response.ok) throw await startFailure(response);
    return response;
  }) }, { reporter: ports.reporter });
}

/** Only the status and the one known delivery code leave a refused response's body. */
async function startFailure(response: Response): Promise<Error> {
  // A body that cannot be read as JSON carries no code; the status still explains the refusal.
  const body: unknown = await response.json().catch((unreadable: unknown) => ({ unreadable }));
  return Object.assign(new Error("AG-UI run failed to start"), { status: response.status },
    carriesApprovalDeliveryUnknown({ value: body }) ? { code: APPROVAL_DELIVERY_UNKNOWN_CODE } : {});
}

/** Bind a host endpoint to the AG-UI lifecycle; the fetch agent is the default. */
export function createAgUiRunClient(
  { ports }: { ports: AgUiClientPorts }, _optional: Record<string, never> = {},
): AgUiRunClient {
  return runClient({ ports });
}

function runClient(
  { ports: raw }: { ports: AgUiClientPorts },
  { prepareStart, prepareResume }: { prepareStart?: SegmentHook; prepareResume?: SegmentHook } = {},
): AgUiRunClient {
  const ports = raw.trackFetch && !raw.createAgent ? { ...raw, fetch: raw.trackFetch(raw.fetch ?? globalThis.fetch) } : raw;
  const turns = new Map<string, AgUiRunTurn>();
  const acceptedRuns = new Map<string, AcceptedEntry>();
  const binding = ports.durableLocalCli;
  return {
    ...(binding ? { durableLocalCli: true } : {}),
    isAcceptedAgUiRun: ({ runId }): boolean => acceptedRuns.has(runId),
    isAgUiRunId: ({ runId }): boolean => runId.startsWith(ports.runIdPrefix),
    handleAgUiEvent: ({ event, ctx }): void => handleAgUiEvent({ event, ctx, onLiveEvent: ports.onLiveEvent }),
    startAgUiRun: ({ input, handlers, durable }): Promise<{ runId: string }> =>
      startRun({ ports, turns, input, handlers, durable, acceptedRuns }, prepareStart ? { prepare: prepareStart } : {}),
    resumeAgUiRun: ({ input, handlers, threadId, parentRunId, resume }): Promise<{ runId: string }> =>
      startRun({ ports, turns, input, handlers, resume: { threadId, parentRunId, resume }, acceptedRuns }, prepareResume ? { prepare: prepareResume } : {}),
    reattachAgUiRun,
    fetchAgUiRunStatus,
    async stopAgUiRun({ runId }, _optional = {}): Promise<void> {
      const accepted = acceptedRuns.get(runId);
      if (accepted && binding) return cancelAcceptedOnce({ entry: accepted, binding });
      const turn = turns.get(runId);
      if (turn?.durable) {
        if (turn.durable.accepted) return cancelAcceptedOnce({ entry: turn.durable.accepted, binding: turn.durable.binding });
        turn.durable.requestStop();
        return turn.durable.pendingCancel;
      }
      turn?.agent.abortRun();
      turn?.handlers.onTurnState?.("canceled");
    },
  };
}

type ApprovalCopy = AgUiApprovalRelayPorts["copy"] & { noReply: string };

/** Bind the neutral run client and live confirmation relay to host ports and public copy. */
export function createAgUiApprovalRunClient(
  { ports, copy }: { ports: AgUiClientPorts; copy: ApprovalCopy }, _optional: Record<string, never> = {},
): AgUiRunClient & { approvals: AgUiApprovalPoster } {
  const approvals = createAgUiApprovalRelay({ ports: {
    copy,
    resume: (required, optional) => client.resumeAgUiRun(required, optional),
    isAccepted: (required) => client.isAcceptedAgUiRun?.(required, {}) ?? false,
  } });
  const client = runClient({ ports: { ...ports, observe: (required, optional) => {
    approvals.observe(required, {});
    ports.observe?.(required, optional);
  } } }, {
    prepareStart: ({ wire, input, handlers }) => {
      let stopped = false;
      const guarded = guardTerminalOutcome({ handlers, copy,
        intentionalStop: () => stopped || input.signal.aborted || Boolean(input.cancelSignal?.aborted) });
      const relayed = approvals.beginTurn({ threadId: wire.threadId, signal: input.signal, handlers: guarded, segmentRunId: wire.runId }, {
        onStop: () => { stopped = true; },
        ...(input.cancelSignal ? { cancelSignal: input.cancelSignal } : {}),
        stopResume: runId => { void client.stopAgUiRun({ runId }).catch(() => undefined); },
      });
      return {
        handlers: relayed,
        started: runId => approvals.confirmStart({ segmentRunId: wire.runId, runId }),
        reject: () => approvals.discard({ runId: wire.runId }),
      };
    },
    prepareResume: ({ wire, handlers }) => {
      approvals.bindResume({ input: wire });
      return { handlers };
    },
  });
  return { ...client, approvals, async stopAgUiRun(required, optional = {}): Promise<void> {
    const resumeRunId = approvals.release(required, {});
    const main = client.stopAgUiRun(required, optional);
    if (!resumeRunId || resumeRunId === required.runId) return main;
    await Promise.all([main, client.stopAgUiRun({ runId: resumeRunId }, optional)]);
  } };
}

export { guardTerminalOutcome };
