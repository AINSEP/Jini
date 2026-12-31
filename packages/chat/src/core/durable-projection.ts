import { displayDiagnosticText } from './run-events/display-diagnostic.js';
import { processExitNotice } from './run-events/process-exit.js';
import { acceptedInputEvent } from './accepted-input.js';
import { RUN_TIMING_EVENT } from './run-timing.js';
import { failureReason, fromThrown } from '@jini-ai/core/redaction';
import { CONTINUATION_DIVIDER } from "./durable-runs/continuation.js";

import type { ChatMessage } from './messages.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/** Ext events this package's run stream emits to name a state, not to carry a piece of content. Each
 * says what it is about, so an equal one is the same event delivered again. */
const STATE_EXT_EVENTS: ReadonlySet<string> = new Set([
  'a2ui', 'mcp-ui', 'slow_running', 'background_task', 'stage_start', 'stage_end', 'surface_request', 'surface_response', RUN_TIMING_EVENT,
]);

/** A mid-run or peer message is named by its own id, so a redelivery matches it. A mid-run message
 * has several receipts (optimistic, queued, consumed), and each is kept. */
function receiptIdentity({ event }: { event: AgentEvent }): string | undefined {
  const input = acceptedInputEvent({ event })?.data as { id: string; deliveryState?: string; optimistic?: boolean } | undefined;
  if (input) return `input:${JSON.stringify([input.id, input.deliveryState, input.optimistic])}`;
  if (event.kind !== 'ext' || event.name !== 'peer_message') return undefined;
  const uuid = (event.data as { uuid?: unknown } | null)?.uuid;
  return typeof uuid === 'string' ? `peer:${uuid}` : undefined;
}

/** Whether equal copies of this event may be separate events: two segments can have identical
 * usage counters, and a host streaming content as ext events repeats short pieces. */
function canRepeat({ event }: { event: AgentEvent }): boolean {
  return event.kind === 'usage' || (event.kind === 'ext' && !STATE_EXT_EVENTS.has(event.name));
}

function identity(event: AgentEvent, occurrences: Map<string, number>): string {
  const wire = event as AgentEvent & { cursor?: string | number; eventId?: string };
  if (wire.eventId !== undefined) return `event:${wire.eventId}`;
  if (wire.cursor !== undefined) return `cursor:${wire.cursor}`;
  if (event.kind === 'tool_use') return `use:${event.id}`;
  if (event.kind === 'tool_result') return `result:${event.toolUseId}`;
  const receipt = receiptIdentity({ event });
  if (receipt !== undefined) return receipt;
  const snapshot = JSON.stringify(event);
  if (!canRepeat({ event })) return snapshot;
  // Two segments can have identical counters. Match occurrence-for-occurrence during replay,
  // rather than treating equal charges as the same event and silently dropping one segment.
  // A repeated ext piece is matched the same way, so it is not dropped either.
  const occurrence = (occurrences.get(snapshot) ?? 0) + 1;
  occurrences.set(snapshot, occurrence);
  return `repeat:${snapshot}:${occurrence}`;
}

function textOf(events: readonly AgentEvent[]): string {
  return events.filter((event) => event.kind === 'text').map((event) => event.text).join('');
}

/** Records `key` and reports whether it was new, so each identifiable event is merged once. */
function claimNewKey({ key, keys }: { key: string; keys: Set<string> }): boolean {
  if (keys.has(key)) return false;
  keys.add(key);
  return true;
}

const NO_ROLLOUT = /no rollout found for thread id/;

/** The missing native resume diagnostic, in either the status or the raw-line form a runtime emits. */
function isNoRolloutDiagnostic({ event }: { event: AgentEvent }): boolean {
  if (event.kind === 'status') return NO_ROLLOUT.test(`${event.label}\n${event.detail ?? ''}`);
  return event.kind === 'raw' && NO_ROLLOUT.test(event.line);
}

/** Saved checkpoints can coalesce deltas and a completion may replay only a prefix. Keep the
 * saved projection, merge identifiable events, and append only text beyond its saved prefix.
 *
 * Usage and ext events without their own identity are counted from the start of each list. A replay
 * of only the tail therefore needs an `eventId` or a `cursor` on each event, or an equal event it
 * repeats from earlier is taken as already saved. */
export function mergeRunEvents({ saved, incoming }: { saved?: readonly AgentEvent[] | undefined; incoming: readonly AgentEvent[] }, _optional = {}): AgentEvent[] {
  const previous = saved ?? [];
  const result = [...previous];
  const savedRepeats = new Map<string, number>();
  const incomingRepeats = new Map<string, number>();
  const keys = new Set(previous.map(event => identity(event, savedRepeats)));
  const before = textOf(previous);
  const after = textOf(incoming);
  let skip = after.startsWith(before) ? before.length : after.length;
  for (const event of incoming) {
    if (event.kind === 'text') {
      const text = event.text.slice(skip);
      skip = Math.max(0, skip - event.text.length);
      if (text) result.push({ ...event, text });
      continue;
    }
    if (claimNewKey({ key: identity(event, incomingRepeats), keys })) {
      result.push(event);
    }
  }
  return result;
}

/** A recovered attempt stays visibly in progress until new text or tool work supersedes its marker. */
export function continuingRunNotice({ events, active }: { events: readonly AgentEvent[] | undefined; active: boolean }, _optional = {}): string | null {
  if (!active) return null;
  const list = events ?? [];
  const marker = list.findLastIndex((event) => event.kind === 'status' && event.code === 'run_recovering');
  if (marker < 0) return null;
  const markerEvent = list[marker];
  if (markerEvent?.kind === 'status' && markerEvent.label === '') return null;
  const progressed = list.slice(marker + 1).some((event) => event.kind === 'text' || event.kind === 'tool_use' || event.kind === 'tool_result');
  return progressed ? null : 'Continuing…';
}

export function preserveAssistantContent({ saved, incoming }: { saved: string; incoming: string }, _optional = {}): string {
  return incoming.length >= saved.length ? incoming : saved;
}

function lastTerminalNotice(events: ChatMessage['events']) {
  return events?.findLast((event) => event.kind === 'status' &&
    (/^run_terminal(?:_|$)/.test(event.code ?? '') || /failed|stopped|restarted|could not|not logged in|cancell?ed/i.test(event.label)));
}

function savedFailureRecord(events: ChatMessage['events']) {
  const evidence = events?.findLast(event => event.kind === 'status' && event.failure);
  return evidence?.kind === 'status' ? fromThrown({ error: evidence.failure }) : null;
}

function savedWorkFailureNotice(events: ChatMessage['events']): string | undefined {
  const notice = lastTerminalNotice(events);
  return notice?.kind === 'status' && notice.code === 'run_terminal_work_saved' ? notice.label : undefined;
}

function savedFailureReason(events: ChatMessage['events']): string | null {
  const failure = savedFailureRecord(events);
  return failure ? (visibleFailureLine({ failure }) ?? null) : null;
}

// Older transcripts and recovery notices store process facts as the last line of the detail.
const EXIT_DETAIL = /(?:^|\n)(?:Details:\s*)?exit code (?:none|-?\d+)(?:, signal (?:none|SIG[A-Z0-9]+))?, resumable (yes|no)\.?\s*$/i;

function savedProcessExit(event: AgentEvent | undefined): { reason: string; preceding: string; details: string } | null {
  if (event?.kind !== 'status' || !event.detail) return null;
  const exit = EXIT_DETAIL.exec(event.detail);
  if (!exit) return null;
  return {
    reason: processExitNotice(exit[1]?.toLowerCase() === 'yes' ? 'yes' : 'no'),
    preceding: event.detail.slice(0, exit.index).trim(),
    details: failureReason({ failure: fromThrown({ error: exit[0].trim() }, { code: 'CHAT_AGENT_PROCESS_EXITED' }) }),
  };
}

const VISIBLE_REASON_LIMIT = 200;

type SavedFailure = NonNullable<ReturnType<typeof savedFailureRecord>>;

function reportedFailureLine({ failure }: { failure: SavedFailure }): string | undefined {
  const { vendorMessage, stderrTail } = failure;
  return vendorMessage?.split('\n').map(displayDiagnosticText).find(Boolean)
    ?? stderrTail?.split('\n').map(displayDiagnosticText).findLast(Boolean);
}

/** The one line that says what went wrong, from whatever the record has. */
function visibleFailureLine({ failure }: { failure: SavedFailure }): string | undefined {
  if (failure.code === 'RUN_INTERRUPTED') return 'The server restarted before the run finished.';
  const { status, exitCode, signal } = failure;
  const processExit = exitCode !== undefined || signal;
  const plainExit = processExit ? processExitNotice() : undefined;
  const line = reportedFailureLine({ failure }) || (status && `HTTP ${status}`) || plainExit;
  return line && line.length > VISIBLE_REASON_LIMIT ? `${line.slice(0, VISIBLE_REASON_LIMIT)}…` : line;
}

/** Known terminal outcomes already have actionable copy; keep their codes in the diagnostics. */
function visibleFailureCode(failure: SavedFailure, saved: string | undefined): string {
  return saved || /^(?:AGENT_EXIT_|AGENT_SIGNAL_|RUN_INTERRUPTED$)/.test(failure.code) ? '' : failure.code;
}

/** A recorded failure split for display. `reason` is null when there is no message of its own or the
 * reply already says it; `details` is the whole diagnostic, for copying. */
export function terminalFailureParts({ message }: { message: ChatMessage }, _optional = {}): { reason: string | null; code: string; details: string } | null {
  const failure = message.runStatus === 'failed' ? savedFailureRecord(message.events) : null;
  if (!failure) {
    const exit = message.runStatus === 'failed' ? savedProcessExit(lastTerminalNotice(message.events)) : null;
    return exit ? { reason: null, code: '', details: exit.details } : null;
  }
  const saved = savedWorkFailureNotice(message.events);
  const reason = saved ?? visibleFailureLine({ failure });
  return {
    reason: reason && !message.content.includes(reason) ? reason : null,
    code: visibleFailureCode(failure, saved),
    details: failureReason({ failure }),
  };
}

/** A recovered run settles with its own outcome, even if the earlier attempt reached a limit. */
export function outputLimitNotice(events: ChatMessage['events']): string | null {
  const notice = events?.findLast(event => event.kind === 'status' && (event.code === 'output_limit' || event.code === 'run_recovering'));
  return notice?.kind === 'status' && notice.code === 'output_limit' ? notice.label : null;
}

/** Terminal failure belongs to the message. Legacy resend instructions are display-only;
 * changing this copy must never execute or reopen an old terminal run. */
export function terminalMessageNotice({ message }: { message: ChatMessage }, _optional = {}): string | null {
  if (message.runStatus === 'succeeded') return outputLimitNotice(message.events);
  if (message.runStatus === 'failed') return failedRunNotice(message.events);
  if (message.runStatus !== 'canceled') return null;
  // A person's stop is not a failure: the killed CLI's exit line, or an earlier "failed" status
  // from the same turn, must not be shown as why the run ended.
  const notice = lastTerminalNotice(message.events?.filter(event => !isFailureStatus(event)));
  return notice?.kind === 'status' ? terminalStatusText({ notice, canceled: true }) : 'Stopped.';
}

function isFailureStatus(event: AgentEvent): boolean {
  return event.kind === 'status' && (event.failure !== undefined || /failed|could not|not logged in/i.test(event.label));
}

/** The write gateway and the agent CLIs' own file writers. Shell commands are left out: one may
 * only have read. */
const WRITE_TOOL = /^(?:(?:mcp__.+__)?execute_delegated_tool|Write|Edit|MultiEdit|NotebookEdit|write|create_file|str_replace_edit|apply_patch)$/;
/** A result that reports the write did not happen without being an error. */
const NOTHING_WRITTEN = /"(?:cancell?ed|denied)":\s*true|"started":\s*false|awaiting_approval/;
const READING_TOOL_ID = /(?:^|[._])(?:get|list|read|search|find|describe|preview|status|stats|check)(?:[._]|$)/;

/** True when a stopped or failed run had already completed a write. O(n) in the saved events. */
export function savedWorkBeforeTerminal({ message }: { message: ChatMessage }, _optional = {}): boolean {
  if (message.runStatus !== 'failed' && message.runStatus !== 'canceled') return false;
  const events = message.events ?? [];
  const writes = new Set(events.flatMap(event => {
    if (event.kind !== 'tool_use' || !WRITE_TOOL.test(event.name)) return [];
    const toolId = (event.input as { toolId?: unknown } | null)?.toolId;
    return typeof toolId === 'string' && READING_TOOL_ID.test(toolId) ? [] : [event.id];
  }));
  return events.some(event => event.kind === 'tool_result' && writes.has(event.toolUseId)
    && !event.isError && event.outcome !== 'unknown' && !NOTHING_WRITTEN.test(event.content));
}

function failedRunNotice(events: ChatMessage['events']): string {
  const reason = savedWorkFailureNotice(events) ?? savedFailureReason(events);
  if (reason) return reason;
  const notice = lastTerminalNotice(events);
  return notice?.kind === 'status' ? legacyFailureText(notice) : 'This turn failed.';
}

function legacyFailureText(notice: Extract<AgentEvent, { kind: 'status' }>): string {
  const exit = savedProcessExit(notice);
  const detail = (exit?.preceding ?? notice.detail)?.split('\n').map(displayDiagnosticText).filter(Boolean).join('\n');
  if (exit && !detail) return exit.reason;
  const label = displayDiagnosticText(notice.label) ?? 'This turn failed.';
  return terminalStatusText({ notice: { ...notice, label, detail: detail ?? '' }, canceled: false });
}

/** Cancellation is an ordinary decision; saved process diagnostics remain available to the host.
 * Keep meaningful stop/recovery explanations while hiding CLI exit metadata. O(n) notice text. */
function terminalStatusText({ notice, canceled }: { notice: Extract<AgentEvent, { kind: 'status' }>; canceled: boolean }): string {
  const label = canceled && /^(?:Run )?cancell?ed[.!]?$/i.test(notice.label) ? 'Canceled.' : notice.label;
  const detail = canceled && /^exit code (?:none|-?\d+), signal (?:none|SIG[A-Z0-9]+), resumable (?:yes|no)(?:[., ]|$)/i.test(notice.detail ?? '') ? undefined : notice.detail;
  // Legacy saved exit notices omitted punctuation before the separate recovery instruction.
  const separator = label === 'Run failed — the agent process exited without answering' && /^[A-Z]/.test(detail ?? '') ? '. ' : ' ';
  return [label, detail].filter(Boolean).join(separator).replace(/Send your message again to retry\.?/gi, '').trim();
}

/** The first answer has no earlier segment to divide, even if startup was retried. Only saved
 * visible text can justify a Continued divider; the recovery marker still records the attempt. */
export function recoveredRunEvents({ saved }: { saved: readonly AgentEvent[] }, { notice = 'visible' }: { notice?: 'visible' | 'silent' } = {}): AgentEvent[] {
  if (notice === 'silent') {
    // A missing rollout is an expected reconstruction fallback, not a failed user turn. Keep an
    // invisible attempt marker for fencing/diagnostic offsets, and preserve all unrelated work.
    const attemptStart = saved.findLastIndex(event => event.kind === 'status' && event.code === 'run_recovering') + 1;
    const diagnostic = saved.findIndex((event, index) => index >= attemptStart && isNoRolloutDiagnostic({ event }));
    const events = saved.filter((event, index) => {
      if (diagnostic < 0 || index < attemptStart) return true;
      if (event.kind === 'status' && event.label === 'Run failed — the agent process exited without answering') return false;
      return !isNoRolloutDiagnostic({ event });
    });
    return [...events, { kind: 'status', code: 'run_recovering', label: '' }];
  }
  const hasAnswer = saved.some(event => event.kind === 'text' && event.text.trim().length > 0);
  return [...saved, ...(hasAnswer ? [{ kind: 'text' as const, text: CONTINUATION_DIVIDER }] : []),
    { kind: 'status', code: 'run_recovering', label: 'Continuing…' }];
}
