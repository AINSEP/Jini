/** Pure chat-event to AG-UI projection; lifecycle state belongs to one run.
 * Daemon payloads are reduced to chat events by `run-events` `translateRunAgentPayload`, the one
 * reducer; this file only projects. AG-UI has no standard field for a tool call's display
 * correlation or for a tool result's error flag, media and outcome, so those ride as extra fields
 * under their chat-event names (the official event schemas are passthrough); `event-reduction.ts`
 * reads them back. Strict interruption ordering closes a message before a tool starts. IDs and custom event names
 * are injected, with official AG-UI types authoritative; auth, routes and encoder stay with the host.
 * The host emits RUN_STARTED and terminal RUN_FINISHED/RUN_ERROR outside this pure projection. */
import { EventType, type AGUIEvent, type Interrupt } from '@ag-ui/core';
import { InterruptSchema } from '@ag-ui/core/schemas';
import { failureReason } from '@jini-ai/core/redaction';
import { readSseFrames, readTerminalReason, translateRunFrame, type RunFrameCarry, type RunFrameOutcome, type RunNotices } from '../run-events/entry.js';
import { confirmationInterrupt } from './resume.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

export { confirmationInterrupt, readConfirmationResume, createAgUiPauseStore } from './resume.js';
export { readApprovalChoiceSchema, type AgUiApprovalCardAnswerer, type ApprovalCardRequest,
  type AgUiApprovalCardReopener, type ApprovalCardAnswer, type ApprovalCardReopenResult } from './approval-cards.js';

export interface EventIdGenerator {
  next(args: { prefix: string; ordinal: number }): string;
}
export interface CustomEventNames {
  readonly usage: string;
  readonly status: string;
  readonly extensionPrefix: string;
}

export type AgUiEvent = Extract<
  AGUIEvent,
  {
    type:
      | EventType.RUN_STARTED
      | EventType.RUN_FINISHED
      | EventType.RUN_ERROR
      | EventType.TEXT_MESSAGE_START
      | EventType.TEXT_MESSAGE_CONTENT
      | EventType.TEXT_MESSAGE_END
      | EventType.REASONING_START
      | EventType.REASONING_MESSAGE_START
      | EventType.REASONING_MESSAGE_CONTENT
      | EventType.REASONING_MESSAGE_END
      | EventType.REASONING_END
      | EventType.TOOL_CALL_START
      | EventType.TOOL_CALL_ARGS
      | EventType.TOOL_CALL_END
      | EventType.TOOL_CALL_RESULT
      | EventType.RAW
      | EventType.CUSTOM;
  }
>;

export interface AgUiTranslationState {
  openTextMessageId: string | null;
  openReasoningMessageId: string | null;

  nextId: number;
  readonly ids: EventIdGenerator;
  readonly customEventNames: CustomEventNames;
}

/** Create isolated per-run translation state with explicit IDs and custom-event wire names. */
export function createAgUiTranslationState({ ids, customEventNames }: { ids: EventIdGenerator; customEventNames: CustomEventNames }): AgUiTranslationState {
  return { openTextMessageId: null, openReasoningMessageId: null, nextId: 0, ids, customEventNames: { ...customEventNames } };
}

function mintId({ state, prefix }: { state: AgUiTranslationState; prefix: string }): string {
  state.nextId += 1;
  return state.ids.next({ prefix, ordinal: state.nextId });
}

/** Close open text/reasoning before the host emits RUN_FINISHED or RUN_ERROR. */
export function closeAgUiRun({ state }: { state: AgUiTranslationState }): AgUiEvent[] {
  const events: AgUiEvent[] = [];
  if (state.openTextMessageId) {
    events.push({ type: EventType.TEXT_MESSAGE_END, messageId: state.openTextMessageId });
    state.openTextMessageId = null;
  }
  if (state.openReasoningMessageId) {
    const messageId = state.openReasoningMessageId;
    events.push({ type: EventType.REASONING_MESSAGE_END, messageId });
    events.push({ type: EventType.REASONING_END, messageId });
    state.openReasoningMessageId = null;
  }
  return events;
}

function handleTextAgentEvent(event: Extract<AgentEvent, { kind: "text" }>, state: AgUiTranslationState): AgUiEvent[] {
  const events: AgUiEvent[] = [];
  if (state.openReasoningMessageId) events.push(...closeAgUiRun({ state }));
  if (!state.openTextMessageId) {
    state.openTextMessageId = mintId({ state, prefix: "msg" });
    events.push({ type: EventType.TEXT_MESSAGE_START, messageId: state.openTextMessageId, role: "assistant" });
  }
  events.push({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: state.openTextMessageId, delta: event.text });
  return events;
}

function handleThinkingAgentEvent(event: Extract<AgentEvent, { kind: "thinking" }>, state: AgUiTranslationState): AgUiEvent[] {
  const events: AgUiEvent[] = [];
  if (state.openTextMessageId) events.push(...closeAgUiRun({ state }));
  if (!state.openReasoningMessageId) {
    state.openReasoningMessageId = mintId({ state, prefix: "reasoning" });
    events.push({ type: EventType.REASONING_START, messageId: state.openReasoningMessageId });
    events.push({ type: EventType.REASONING_MESSAGE_START, messageId: state.openReasoningMessageId, role: "reasoning" });
  }
  events.push({ type: EventType.REASONING_MESSAGE_CONTENT, messageId: state.openReasoningMessageId, delta: event.text });
  return events;
}

function handleToolUseAgentEvent(event: Extract<AgentEvent, { kind: "tool_use" }>, state: AgUiTranslationState): AgUiEvent[] {
  const events: AgUiEvent[] = [];
  if (state.openTextMessageId || state.openReasoningMessageId) events.push(...closeAgUiRun({ state }));
  events.push({
    type: EventType.TOOL_CALL_START, toolCallId: event.id, toolCallName: event.name,
    // Which bridge call this row stands for: the transcript matches a repeated call by it, so
    // without these two a client on this wire cannot tell a duplicate from a second call.
    ...(event.toolOrigin !== undefined ? { toolOrigin: event.toolOrigin } : {}),
    ...(event.bridgeCall !== undefined ? { bridgeCall: event.bridgeCall } : {}),
    // Older AG-UI events have no replacement link.
    ...(event.retryOf !== undefined ? { retryOf: event.retryOf } : {}),
  });
  events.push({ type: EventType.TOOL_CALL_ARGS, toolCallId: event.id, delta: JSON.stringify(event.input ?? {}) });
  events.push({ type: EventType.TOOL_CALL_END, toolCallId: event.id });
  return events;
}

/** A result's optional fields are written only when set, so a plain successful result is the
 *  standard event and nothing more. `isError` is absent for `false`: a reader takes absence as success. */
function handleToolResultAgentEvent(
  { event, state }: { event: Extract<AgentEvent, { kind: "tool_result" }>; state: AgUiTranslationState },
  _optional: Record<string, never> = {},
): AgUiEvent[] {
  return [
    {
      type: EventType.TOOL_CALL_RESULT,
      messageId: mintId({ state, prefix: "tool_result_msg" }),
      toolCallId: event.toolUseId,
      content: event.content,
      role: "tool",
      ...(event.isError ? { isError: true } : {}),
      ...(event.media !== undefined ? { media: event.media } : {}),
      ...(event.outcome !== undefined ? { outcome: event.outcome } : {}),
    },
  ];
}

/** Emit ordered message/tool lifecycles; a tool call closes the preceding message first. */
export function translateAgentEventToAgUi({ event, state }: { event: AgentEvent; state: AgUiTranslationState }): AgUiEvent[] {
  switch (event.kind) {
    case "text":
      return handleTextAgentEvent(event, state);

    case "thinking":
      return handleThinkingAgentEvent(event, state);

    case "tool_use":
      return handleToolUseAgentEvent(event, state);

    case "tool_result":
      return handleToolResultAgentEvent({ event, state });

    case "usage":
      return [{ type: EventType.CUSTOM, name: state.customEventNames.usage, value: event }];

    case "status":
      return [{ type: EventType.CUSTOM, name: state.customEventNames.status, value: event }];

    case "raw":
      return [{ type: EventType.RAW, event: event.line }];

    case "ext":
      return [{ type: EventType.CUSTOM, name: `${state.customEventNames.extensionPrefix}${event.name}`, value: event.data }];

    default: {
      const neverEvent: never = event;
      throw new Error(`translateAgentEventToAgUi: unhandled AgentEvent.kind ${JSON.stringify(neverEvent)}`);
    }
  }
}

interface AgUiFrameContext {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  threadId: string;
  runId: string;
  state: AgUiTranslationState;
  notices: RunNotices;
  write: (event: AgUiEvent) => void;
}

/** Close open messages before emitting a terminal event, preserving synchronous write order. */
function writeAllAgUiEvents({ ctx }: { ctx: AgUiFrameContext }, _optional = {}): void {
  const { write, state } = ctx;
  for (const event of closeAgUiRun({ state })) write(event);
}

type PauseOn = (required: { event: AgUiEvent; cursor: string | undefined }, optional: Record<string, never>) => Interrupt | undefined;
type Frame = { event: string; data: string; cursor?: string | undefined };
type DrainStatus = "succeeded" | "failed" | "canceled";

/** These codes say only that nobody classified the error, so its text is a raw exception. */
const UNCLASSIFIED_CODES: ReadonlySet<string> = new Set(["UNKNOWN", "UNKNOWN_ERROR", "AGENT_TERMINATED_UNKNOWN"]);

type FailureStatus = Extract<AgentEvent, { kind: "status" }> & { failure: NonNullable<Extract<AgentEvent, { kind: "status" }>["failure"]> };

/** The part of a recorded failure any reader of the wire may see: an AG-UI client can be an
 * anonymous visitor. Allow-listed, so a field added to the record later stays private. */
function publicFailure(
  { event, failureMessage, messageIsOutput }: { event: FailureStatus; failureMessage: string; messageIsOutput: boolean },
  _optional = {},
): AgentEvent {
  const { code, status, vendorMessage, stderrTail, nativeEventText } = event.failure;
  const unclassified = UNCLASSIFIED_CODES.has(code);
  // Process output can also be quoted inside the message, or be the whole message.
  const text = unclassified || messageIsOutput ? undefined
    : [stderrTail, nativeEventText].reduce<string | undefined>(
      (kept, internal) => internal && kept ? kept.replaceAll(internal, "").replace(/[\s:]+$/, "") : kept, vendorMessage);
  const failure = { code, ...(status === undefined ? {} : { status }), ...(text ? { vendorMessage: text } : {}) };
  const label = unclassified || (messageIsOutput && vendorMessage) ? failureMessage : failureReason({ failure });
  return { kind: "status", code, label, failure };
}

function isFailureStatus(event: AgentEvent): event is FailureStatus {
  return event.kind === "status" && event.failure !== undefined;
}

function readMessageIsOutput({ raw }: { raw: string }, _optional = {}): boolean {
  try {
    return (JSON.parse(raw) as { payload?: { messageIsOutput?: unknown } } | null)?.payload?.messageIsOutput === true;
  } catch {
    return false;
  }
}

function frameEvent({ event, daemonError, failureMessage }: {
  event: AgentEvent; daemonError: boolean; failureMessage: string;
}): AgentEvent {
  // A failure record is coded evidence, already narrowed to its public part. Bare daemon text stays off the wire.
  if (!daemonError || event.kind !== "status" || event.failure) return event;
  return { kind: "status", label: failureMessage, ...(event.code ? { code: event.code } : {}) };
}

/** The specific text and code of a recorded failure; the host's sentence when there is none. */
function runError(
  { outcome, failureMessage }: { outcome: RunFrameOutcome; failureMessage: string }, _optional = {},
): Extract<AgUiEvent, { type: EventType.RUN_ERROR }> {
  const recorded = outcome.events.find(event => event.kind === "status" && event.failure);
  return recorded?.kind === "status" && recorded.failure
    ? { type: EventType.RUN_ERROR, message: recorded.label, code: recorded.failure.code }
    : { type: EventType.RUN_ERROR, message: failureMessage };
}

/** Offer each projected event to the host before writing it. A refused card is unchanged. */
function writeFrameEvents(
  { frame, outcome, ctx, failureMessage, pauseOn }: {
    frame: Frame; outcome: RunFrameOutcome; ctx: AgUiFrameContext; failureMessage: string; pauseOn: PauseOn | undefined;
  },
): Interrupt | undefined {
  const daemonError = Boolean(outcome.error) && !outcome.terminal;
  const projected = outcome.events.flatMap(event => translateAgentEventToAgUi({
    event: frameEvent({ event, daemonError, failureMessage }), state: ctx.state,
  }));
  for (const event of projected) {
    const interrupt = pauseOn?.({ event, cursor: frame.cursor }, {});
    ctx.write(event);
    if (interrupt) return interrupt;
  }
  return undefined;
}

/** Maps a terminal frame to its closing events and the run's final status; `null` (and nothing
 *  written) for a frame that neither errors nor ends the run. */
function writeFrameTerminal(
  { frame, outcome, ctx, failureMessage }: { frame: { data: string }; outcome: RunFrameOutcome; ctx: AgUiFrameContext; failureMessage: string },
  _optional = {},
): "succeeded" | "failed" | "canceled" | null {
  if (!outcome.error && !outcome.terminal) return null;
  writeAllAgUiEvents({ ctx });
  if (outcome.error) {
    ctx.write(runError({ outcome, failureMessage }));
    return "failed";
  }
  const canceled = outcome.terminal === "canceled";
  const reason = canceled ? "cancelled" : readTerminalReason({ raw: frame.data, wrapped: true }) || "stop";
  ctx.write({ type: EventType.RUN_FINISHED, threadId: ctx.threadId, runId: ctx.runId, result: { reason } });
  return canceled ? "canceled" : "succeeded";
}

function handleFrame(
  { frame, ctx, carry, failureMessage, pauseOn, includeInternalFailureOutput }: {
    frame: Frame; ctx: AgUiFrameContext; carry: RunFrameCarry; failureMessage: string; pauseOn: PauseOn | undefined;
    includeInternalFailureOutput: boolean;
  },
): DrainStatus | null {
  let marked: Interrupt | undefined;
  const translated = translateRunFrame({ kind: frame.event, raw: frame.data, notices: ctx.notices }, {
    carry,
    onAgentPayload: ({ pendingApproval }) => {
      const marker = InterruptSchema.safeParse(pendingApproval);
      // The validator's optional field types include explicit undefined, unlike Interrupt.
      if (marker.success) marked = marker.data as Interrupt;
    },
  });
  // Narrowed once, so the status notice and RUN_ERROR cannot disagree.
  const outcome = includeInternalFailureOutput ? translated : {
    ...translated,
    events: translated.events.map(event => isFailureStatus(event)
      ? publicFailure({ event, failureMessage, messageIsOutput: readMessageIsOutput({ raw: frame.data }) }) : event),
  };
  // The existing daemon marker is control-only. New host parks deliver the ordinary card first.
  const interrupt = marked ?? writeFrameEvents({ frame, outcome, ctx, failureMessage, pauseOn });
  if (!interrupt) return writeFrameTerminal({ frame, outcome, ctx, failureMessage });
  writeAllAgUiEvents({ ctx });
  ctx.write(confirmationInterrupt({ threadId: ctx.threadId, runId: ctx.runId, interrupt }));
  return "succeeded";
}

function writeInterrupted({ ctx, message }: { ctx: AgUiFrameContext; message: string }): void {
  writeAllAgUiEvents({ ctx });
  ctx.write({ type: EventType.RUN_ERROR, message });
}

/** Project daemon frames until a verdict, accepted pause, or interruption. Owns reader cleanup.
 * A recorded failure sends its code, HTTP status and error text. `includeInternalFailureOutput`
 * (default off) sends the whole record, including process output; enable it only where every
 * reader of the stream is trusted. */
export async function drainRunFramesToAgUi(
  ctx: AgUiFrameContext,
  { interruptionMessage = "The response was interrupted. Try again.", failureMessage = "The run failed. Try again.", pauseOn, includeInternalFailureOutput = false }:
    { interruptionMessage?: string; failureMessage?: string; pauseOn?: PauseOn; includeInternalFailureOutput?: boolean } = {},
): Promise<{ status: DrainStatus; error?: unknown }> {
  const carry: RunFrameCarry = {};
  try {
    for await (const frame of readSseFrames({ reader: ctx.reader }, { includeCursor: true })) {
      const status = handleFrame({ frame, ctx, carry, failureMessage, pauseOn, includeInternalFailureOutput });
      if (status) return { status };
    }
  } catch (error) {
    writeInterrupted({ ctx, message: interruptionMessage });
    return { status: "failed", error };
  }
  writeInterrupted({ ctx, message: interruptionMessage });
  return { status: "failed" };
}
