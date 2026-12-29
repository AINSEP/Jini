import { fromThrown, failureReason, type FailureRecord } from '@jini-ai/core/redaction';
/** Compatibility copy of the proposed @jini-ai/chat/core failure API; see the Jini patch. */
import type { AgentEvent, ChatMessage, ChatTransport, RunHandlers, StartRunInput } from "../../../react/kit.js";

import { redactCredentialShapes, redactSecretAssignments, stripControlCharacters, stripCsiSequences, stripOscSequences } from "./agent-failure-scanners.js";

import type { isAbortError } from '@jini-ai/core/text';

/** The host's abort-error test (core's `isAbortError`), injected so this module imports no implementation. */
export type IsAbortError = typeof isAbortError;
export interface AgentFailureHint {
  readonly category: "auth" | "unsupported-client";
  /** Case-insensitive literal alternatives, scoped to this agent's own output. */
  readonly patterns: readonly string[];
  readonly hint: string;
  readonly suggestedAgentId?: string;
}

export interface FailureAgent {
  readonly id: string;
  readonly name: string;
  readonly available?: boolean;
  readonly failureHints?: readonly AgentFailureHint[];
}

export interface AgentFailure {
  readonly failure?: FailureRecord;
  readonly reason: string;
  readonly details: string;
  readonly agentId?: string;
  /** ISO time the failure happened, stamped once when it was recorded. Absent on older saved failures. */
  readonly time?: string;
}

/** A run's recorded end (epoch milliseconds) as a failure time. */
function endedTime({ endedAt }: { endedAt: unknown }, _options: Record<string, never> = {}): string | undefined {
  if (typeof endedAt !== "number") return undefined;
  const date = new Date(endedAt);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function timeField({ time }: { time: string | undefined }, _options: Record<string, never> = {}): { time?: string } {
  return time === undefined ? {} : { time };
}

export const AGENT_FAILURE_EVENT = "agent_failure";
export const GENERIC_AGENT_FAILURE = "The assistant could not continue this answer. Saved work is above.";

/** Strip CSI, OSC (including terminal hyperlinks) and remaining control characters first. */
export function redactAgentFailure({ text }: { text: string }, _optional = {}): string {
  const visible = stripControlCharacters({ text: stripCsiSequences({ text: stripOscSequences({ text }) }) });
  const bearerRedacted = redactCredentialShapes({ text: visible }).replace(/\b(Bearer\s+)[^\s"'<>]+/gi, "$1[REDACTED]");
  return redactSecretAssignments({ text: bearerRedacted })
    .replace(/(Authorization\s*:\s*(?:Basic|Token)\s+)[^\s"'<>]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:key|api[_-]?key|token|access_token|refresh_token|code)=)[^\s"'&#]+/gi, "$1[REDACTED]")
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@");
}

const NOISE = /^(?:Warning:.*(?:256-color|color support)|YOLO mode is enabled|Code discovery:|Hook system message:|Ripgrep is not available|An unexpected critical error occurred:\s*$|Traceback \(most recent call last\):|\s*at\s|\s*File ")/i;
const STRUCTURE = /^(?:[{}\[\],]+|[a-z]\w*:\s|\.\.\.)/;
// "did not load": the daemon's MCP-bridge notice ("The assistant's tools did not load (MCP bridge \"jini\"
// status: pending)...") names no other error word when the bridge left no stderr.
const ERROR_PHRASES: readonly RegExp[] = [
  /\b\w*error\b/i,
  /\b(?:failed|failure|invalid|not valid|unauthorized|unauthenticated|denied|refused|exhausted)\b/i,
  /\b(?:could not|not logged in|not authenticated|authentication required|no longer supported|did not load)\b/i,
  /\bmissing.*key\b/i,
];

/** Whether the line names an error in any of `ERROR_PHRASES`' words, each as whole words. */
function isErrorLine({ line }: { line: string }, _options: Record<string, never> = {}): boolean {
  return ERROR_PHRASES.some((phrase) => phrase.test(line));
}
const GENERIC = /^(?:Run failed — the agent process exited without answering|This turn failed\.?$|The assistant could not (?:continue|finish) this answer\. Saved work is above\.?$|Stopped\.?$)/i;

/** The clock for failures recorded as they happen. Module-level so its identity is stable. */
const systemClock = (): Date => new Date();

function agentIdField({ agentId }: { agentId: string | undefined }, _options: Record<string, never> = {}): { agentId?: string } {
  return agentId ? { agentId } : {};
}

/** A malformed external error payload contributes nothing rather than throwing. */
function extErrorMessage({ data }: { data: unknown }, _options: Record<string, never> = {}): string[] {
  if (!data || typeof data !== "object") return [];
  const message = "message" in data ? data.message : undefined;
  return typeof message === "string" ? [message] : [];
}

/** Raw stderr, structured `error` ext events and error-like statuses are failure text; everything else is not. */
function eventFailureSources(event: AgentEvent): string[] {
  if (event.kind === "raw") return [event.line];
  if (event.kind === "ext") return event.name === "error" ? extErrorMessage({ data: event.data }) : [];
  if (event.kind === "status" && !GENERIC.test(event.label) && (event.code === "agent_error" || isErrorLine({ line: event.label }))) {
    return [[event.label, event.detail].filter(Boolean).join(" ")];
  }
  return [];
}

function isMeaningfulLine(line: string): boolean {
  return Boolean(line) && (!STRUCTURE.test(line) || /^(?:error|failure):/i.test(line)) && !GENERIC.test(line);
}

function eventEvidence(event: AgentEvent): FailureRecord | undefined {
  if (event.kind === 'status') return event.failure;
  if (event.kind !== 'ext' || event.name !== 'error' || !event.data || typeof event.data !== 'object') return undefined;
  if ('failure' in event.data) return fromThrown({ error: event.data });
  if ('code' in event.data && extErrorMessage({ data: event.data }).length) return fromThrown({ error: event.data });
  return undefined;
}

function structuredAgentFailure(evidence: FailureRecord, agentId: string | undefined): AgentFailure {
  const failure = fromThrown({ error: evidence });
  const details = redactAgentFailure({ text: failureReason({ failure }) });
  const reason = redactAgentFailure({ text: failure.vendorMessage || failure.stderrTail || failure.code });
  return { failure, reason: reason.slice(0, 600), details, ...agentIdField({ agentId }) };
}

/** The last error sentence wins over trailing informational lines or an exception object dump. */
export function extractAgentFailure(
  { events, agentId }: { events: readonly AgentEvent[] | undefined; agentId?: string }, _optional = {},
): AgentFailure | null {
  const evidence = events?.map(eventEvidence).findLast(Boolean);
  if (evidence) return structuredAgentFailure(evidence, agentId);
  const sources = (events ?? []).flatMap(eventFailureSources);
  const details = redactAgentFailure({ text: sources.join("\n") }, {}).trim();
  const lines = details.split(/\r?\n/).map(line => line.trim()).filter(line => !NOISE.test(line)).filter(isMeaningfulLine);
  const errors = lines.filter(line => isErrorLine({ line }));
  const reason = (errors[errors.length - 1] ?? lines[lines.length - 1])?.slice(0, 600);
  return reason ? { reason, details, ...agentIdField({ agentId }) } : null;
}

export function matchAgentFailureHint(
  { failure, hints }: { failure: AgentFailure; hints: readonly AgentFailureHint[] }, _optional = {},
): AgentFailureHint | undefined {
  const text = `${failure.reason}\n${failure.details}`.toLowerCase();
  return hints.find(rule => rule.patterns.some(pattern => pattern.length > 0 && text.includes(pattern.toLowerCase())));
}

export function suggestedFailureAgent(
  { hint, agents }: { hint: AgentFailureHint | undefined; agents: readonly FailureAgent[] }, _optional = {},
): FailureAgent | undefined {
  return hint?.suggestedAgentId ? agents.find(agent => agent.id === hint.suggestedAgentId && agent.available === true) : undefined;
}

const ISO_DATE = String.raw`\d{4}-\d{2}-\d{2}`;
/** Hours and minutes, with optional seconds and fraction. */
const ISO_CLOCK = String.raw`\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?`;
/** A zone is required: a time without one names no single moment. */
const ISO_ZONE = String.raw`(?:Z|[+-]\d{2}:?\d{2})`;
const ISO_TIME = new RegExp(`^${ISO_DATE}T${ISO_CLOCK}${ISO_ZONE}$`);

/** A saved time, or `undefined` when old or malformed history holds no usable one. */
export function savedFailureTime({ value }: { value: unknown }, _optional = {}): string | undefined {
  return typeof value === "string" && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

function safeExtensionError(event: Extract<AgentEvent, { kind: 'ext' }>) {
  const failure = eventEvidence(event);
  const text = extErrorMessage({ data: event.data })[0] ?? failure?.vendorMessage ?? '';
  return { message: redactAgentFailure({ text }).slice(0, 2048), ...(failure && { code: failure.code, failure }) };
}

function safeEvent(event: AgentEvent): AgentEvent {
  if (event.kind === 'ext' && event.name === 'error') return { ...event, data: safeExtensionError(event) };
  if (event.kind === "raw") return { ...event, line: redactAgentFailure({ text: event.line }, {}) };
  if (event.kind === "status") return { ...event, ...(event.failure && { failure: fromThrown({ error: event.failure }) }), label: redactAgentFailure({ text: event.label }, {}),
    ...(event.detail === undefined ? {} : { detail: redactAgentFailure({ text: event.detail }, {}) }) };
  return event;
}

/** True when the run already says why it ended (the same notices the chat shows on the message), so
 *  a "no cause reported" card beside it would contradict it. */
function hasTerminalNotice(event: AgentEvent): boolean {
  return event.kind === "status" && (/^(?:run_terminal(?:_|$)|max_tool_turns$)/.test(event.code ?? "")
    || /stopped|restarted|could not|not logged in/i.test(event.label));
}

/** An already-recorded failure keeps its own time, or none: it is never stamped again. Only a failure
 *  being recorded for the first time takes the caller's time. */
function failureTime(
  { events, recordedAt }: { events: readonly AgentEvent[]; recordedAt: (() => string | undefined) | undefined },
  _options: Record<string, never> = {},
): string | undefined {
  const saved = events.findLast(event => event.kind === "ext" && event.name === AGENT_FAILURE_EVENT);
  if (saved?.kind !== "ext") return recordedAt?.();
  const data = saved.data;
  return savedFailureTime({ value: data && typeof data === "object" && "time" in data ? data.time : undefined });
}

/** Drops any earlier projection, redacts what remains and appends one failure card (or the generic notice) for failed runs. */
function projectEvents(
  { events, failed, agentId }: { events: readonly AgentEvent[]; failed: boolean; agentId: string | undefined },
  { recordedAt }: { recordedAt?: () => string | undefined } = {},
): AgentEvent[] {
  const kept = events.filter(event => (event.kind !== "ext" || event.name !== AGENT_FAILURE_EVENT) &&
    !(failed && event.kind === "status" && event.label === GENERIC_AGENT_FAILURE));
  const failure = failed ? extractAgentFailure({ events: kept, ...agentIdField({ agentId }) }, {}) : null;
  const time = failed ? failureTime({ events, recordedAt }) : undefined;
  const fallback: AgentEvent[] = failed && !failure && !kept.some(hasTerminalNotice)
    ? [failureEvent({ reason: GENERIC_AGENT_FAILURE, details: "The assistant stopped without reporting a cause.", ...agentIdField({ agentId }), ...timeField({ time }) })] : [];
  return [...kept.map(safeEvent), ...(failure ? [failureEvent({ ...failure, ...timeField({ time }) })] : fallback)];
}

/** Also the reload path, which reads no clock: a failure recorded here takes the run's saved end
 *  time, or `recordedAt` when a live caller watched it happen. */
export function projectAgentFailureMessage(
  { message }: { message: ChatMessage }, { recordedAt }: { recordedAt?: () => string | undefined } = {},
): ChatMessage {
  if (message.role !== "assistant") return message;
  return { ...message, events: projectEvents({ events: message.events ?? [], failed: message.runStatus === "failed", agentId: message.agentId },
    { recordedAt: () => endedTime({ endedAt: message.endedAt }) ?? recordedAt?.() }) };
}

function failureEvent(failure: AgentFailure): AgentEvent {
  return { kind: "ext", name: AGENT_FAILURE_EVENT, data: failure };
}

/** A start the operator stopped stays a rejection: Jini's run stream already dropped that turn on purpose. */
function stoppedStart({ error, input, isAbortError }: { error: unknown; input: StartRunInput; isAbortError: IsAbortError }, _optional = {}): boolean {
  return isAbortError({ error }) || input.cancelSignal?.aborted === true || input.signal?.aborted === true;
}

/** No daemon run exists for a refused start; Jini treats an empty id as "nothing to stop or follow". */
const NO_RUN_ID = "";

function redactedError({ error }: { error: unknown }, _options: Record<string, never> = {}): Error {
  const failure = fromThrown({ error });
  const text = error instanceof Error ? error.message : failure.vendorMessage ?? '';
  const safe = new Error(redactAgentFailure({ text }, {}).slice(0, 2048));
  return failure.code === 'UNKNOWN_ERROR' ? safe : Object.assign(safe, { code: failure.code, failure });
}

function wrapFailureHandlers(
  { handlers, now, live }: { handlers: RunHandlers; now: () => Date; live: boolean },
  { agentId }: { agentId?: string | undefined } = {},
): { sink: RunHandlers; watched: () => void } {
  // `live`: the failure can only be happening now. A reattach may replay a run that failed long ago,
  // so it reads the clock only once it has seen that run still going (or the attach itself failed).
  let watching = live;
  let recorded: string | undefined;
  let endedAt: number | undefined;
  const recordedAt = () => (recorded ??= endedTime({ endedAt }) ?? (watching ? now().toISOString() : undefined));
  let events: AgentEvent[] = [];
  let failed = false;
  let errorEvent: Extract<AgentEvent, { kind: "status" }> | undefined;
  const { onCheckpoint, onTerminal } = handlers;
  const sink: RunHandlers = {
    ...handlers,
    ...(onTerminal ? { onTerminal(event) { endedAt = event.endedAt; onTerminal(event); } } : {}),
    onEvent(event) { events.push(event); handlers.onEvent(safeEvent(event)); },
    ...(onCheckpoint ? { onCheckpoint(message: ChatMessage) {
      events = message.events ?? [];
      failed = message.runStatus === "failed";
      agentId = message.agentId ?? agentId;
      endedAt = message.endedAt ?? endedAt;
      if (message.runStatus === "running" || message.runStatus === "queued") watching = true;
      onCheckpoint(projectAgentFailureMessage({ message: { ...message, ...agentIdField({ agentId }) } }, { recordedAt }));
    } } : {}),
    onError(error) {
      failed = true;
      const cause = fromThrown({ error });
      errorEvent = { kind: "status", code: "agent_error", label: error.message,
        ...(cause.code !== 'UNKNOWN_ERROR' && { failure: cause }) };
      events.push(errorEvent);
      const failure = extractAgentFailure({ events, ...agentIdField({ agentId }) }, {});
      if (failure) handlers.onEvent(failureEvent({ ...failure, ...timeField({ time: failureTime({ events, recordedAt }) }) }));
      handlers.onError(redactedError({ error }));
    },
    onDone(finalEvents) {
      // The durable final event array is authoritative, not a replay of the collected prefix.
      if (finalEvents.length > 0) events = finalEvents;
      const pending = errorEvent;
      // An error with no text and no code says nothing; the terminal notice or the fallback card speaks for it.
      const saysSomething = pending !== undefined && (pending.label !== "" || pending.failure !== undefined);
      if (saysSomething && !events.some(event => event.kind === "status" && event.label === pending.label)) {
        events = [...events, pending];
      }
      handlers.onDone(projectEvents({ events, failed, agentId }, { recordedAt }));
    },
  };
  return { sink, watched() { watching = true; } };
}

/** Wrap the existing transport; preserve optional checkpoint support and every lifecycle effect. */
export function withAgentFailureSurface(
  { transport, isAbortError }: { transport: ChatTransport; isAbortError: IsAbortError }, { now = systemClock }: { now?: () => Date } = {},
): ChatTransport {
  return {
    ...transport,
    async startRun(input, handlers) {
      const { sink } = wrapFailureHandlers({ handlers, now, live: true }, { agentId: input.agentId });
      try { return await transport.startRun(input, sink); }
      catch (error) {
        const safe = redactedError({ error });
        sink.onError(safe);
        if (stoppedStart({ error, input, isAbortError }, {})) throw safe;
        // A refused start (e.g. `POST /api/runs` → 500) resolves instead of rejecting: Jini removes a
        // rejected turn from the transcript, which silently dropped the operator's message. Resolved,
        // the turn stays with its failed reply carrying the error `sink.onError` just reported.
        return { runId: NO_RUN_ID };
      }
    },
    async reattachRun(runId, handlers, options) {
      const { sink, watched } = wrapFailureHandlers({ handlers, now, live: false });
      try { await transport.reattachRun(runId, sink, options); }
      catch (error) {
        const safe = redactedError({ error });
        watched();
        sink.onError(safe);
        throw safe;
      }
    },
  };
}
