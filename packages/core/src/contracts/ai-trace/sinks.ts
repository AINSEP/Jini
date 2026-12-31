/**
 * @module ai-trace/sinks
 * The two backend-free sinks: `noop` (tracing off costs one no-op call per event) and
 * `recording` (in-memory; tests, local debugging, and the swap-proof reference).
 */
import type { FailureRecord } from '../../failure-record.js';
import { keepTextStart } from '../../redaction-cut.js';
import { ERROR_TEXT_LIMIT } from './capture.js';
import type { AiCapturedText, AiContentCapture, AiTraceEvent, AiTracePayloadSizes, AiTraceRunFinished, AiTraceSink, AiTraceToolCall } from './types.js';

/** One error message as a destination without full capture gets it. */
function narrowText({ message, label, keep }: { message: string; label: string; keep: boolean }): string {
  return keep ? keepTextStart({ text: message, max: ERROR_TEXT_LIMIT }) : label;
}

/** The failure's facts, with its message only where error text is kept and never its stderr. */
function narrowFailure({ failure, keep }: { failure: FailureRecord; keep: boolean }): FailureRecord {
  const { vendorMessage, stderrTail: _tail, nativeEventText, ...facts } = failure;
  return {
    ...facts,
    ...(keep && vendorMessage !== undefined && { vendorMessage: keepTextStart({ text: vendorMessage, max: ERROR_TEXT_LIMIT }) }),
    ...(keep && nativeEventText !== undefined && { nativeEventText: keepTextStart({ text: nativeEventText, max: ERROR_TEXT_LIMIT }) }),
  };
}

type RunError = NonNullable<Extract<AiTraceEvent, { kind: 'run_finished' }>['error']>;

function narrowRunError({ error, keepsErrorText, content }: { error: RunError; keepsErrorText: boolean; content: AiCapturedText | null }): RunError {
  const { message, messageIsOutput, failure, content: _full, ...rest } = error;
  const keep = keepsErrorText && messageIsOutput !== true;
  return { ...rest, message: narrowText({ message, label: 'run_error', keep }), content, ...(failure && { failure: narrowFailure({ failure, keep }) }) };
}

function narrowTurn({ event, keepsErrorText, text }: {
  event: Extract<AiTraceEvent, { kind: 'model_turn' }>; keepsErrorText: boolean; text: (content: AiCapturedText | null | undefined) => AiCapturedText | null;
}): AiTraceEvent {
  const { errorIsOutput, ...turn } = event;
  const keep = keepsErrorText && errorIsOutput !== true;
  const error = turn.error === null ? null : narrowText({ message: turn.error, label: 'model_error', keep });
  return { ...turn, input: text(event.input), output: text(event.output), reasoning: text(event.reasoning), errorContent: text(event.errorContent), error };
}

function narrowToolCall({ event, keepsErrorText, text }: {
  event: Extract<AiTraceEvent, { kind: 'tool_call' }>; keepsErrorText: boolean; text: (content: AiCapturedText | null | undefined) => AiCapturedText | null;
}): AiTraceEvent {
  const { errorText, childThreads, ...call } = event;
  const children = keepsErrorText ? childThreads : childThreads?.map(({ nativeEventText: _text, ...facts }) => facts);
  return { ...call, ...(children && { childThreads: children }), input: text(event.input), output: text(event.output), ...(keepsErrorText && errorText !== undefined ? { errorText: keepTextStart({ text: errorText, max: ERROR_TEXT_LIMIT }) } : {}) };
}

/** Preserve each destination's content policy when another sink opts into full capture.
 * No prompt, response, reasoning, tool text or error prose crosses a metadata-only boundary, except
 * error text to a destination that keeps it. @complexity O(1); captured text is never copied. */
function eventForCapture({ event, mode, keepsErrorText }: { event: AiTraceEvent; mode: AiContentCapture; keepsErrorText: boolean }): AiTraceEvent {
  if (mode === 'full') return event;
  const text = (value: AiCapturedText | null | undefined) => mode === 'off' || !value ? null
    : { chars: value.chars, ...(value.bytes === undefined ? {} : { bytes: value.bytes }) };
  switch (event.kind) {
    case 'run_started': return { ...event, input: text(event.input) };
    case 'model_turn': return narrowTurn({ event, keepsErrorText, text });
    case 'tool_call': {
      return narrowToolCall({ event, text, keepsErrorText });
    }
    case 'run_finished': return { ...event, error: event.error === null ? null : narrowRunError({ error: event.error, keepsErrorText, content: text(event.error.content) }) };
    default: {
      // Unreachable: every AiTraceEvent kind has a case above, and a new kind fails typecheck here.
      const unhandled: never = event;
      throw new TypeError(`Unknown AI trace event kind: ${String((unhandled as { kind?: unknown }).kind)}`);
    }
  }
}

export const noopAiTraceSink: AiTraceSink = { record: () => {} };

/** Calls `load` right away and settles with its result; a synchronous throw becomes a rejection. */
function settleSync<T>({ load }: { load: () => T | PromiseLike<T> }, _optional = {}): Promise<T> {
  try {
    return Promise.resolve(load());
  } catch (error) {
    return Promise.reject(error);
  }
}

export interface RecordingAiTraceSink extends AiTraceSink {
  readonly events: readonly AiTraceEvent[];
}

export function createRecordingAiTraceSink(_required: Record<string, never> = {}): RecordingAiTraceSink {
  const events: AiTraceEvent[] = [];
  return { events, record: (event) => void events.push(event) };
}

/**
 * Fans one trace out to several backends (e.g. Langfuse + a local recorder) without either knowing.
 * @param required - Independent backend ports; each is attempted even when an earlier one fails.
 * @param options - Optional failure reporter, itself guarded so logging cannot break a run.
 * @returns A port that contains record, flush, and shutdown failures per sink.
 * Full content is requested only by explicit sink opt-in; other destinations receive their own policy.
 * @complexity O(s) delivery and cleanup for s sinks; cleanup runs concurrently.
 */
export function createFanOutAiTraceSink({ sinks }: { sinks: readonly AiTraceSink[] }, { onSinkError }: { onSinkError?: (error: unknown) => void } = {}): AiTraceSink {
  return {
    capture: sinks.some((sink) => sink.capture === 'full') ? 'full' : 'metadata',
    get keepsErrorText() { return sinks.some(sink => sink.keepsErrorText === true); },
    record: (event) => {
      for (const sink of sinks) {
        try { sink.record(eventForCapture({ event, mode: sink.capture ?? 'metadata', keepsErrorText: sink.keepsErrorText === true })); } catch (error) { reportError({ error, onError: onSinkError }); }
      }
    },
    finishInterrupted: (event) => {
      for (const sink of sinks) {
        const policy = { mode: sink.capture ?? 'metadata', keepsErrorText: sink.keepsErrorText === true };
        try { sink.finishInterrupted?.(eventForCapture({ event, ...policy }) as AiTraceRunFinished); } catch (error) { reportError({ error, onError: onSinkError }); }
      }
    },
    toolStarted: (event) => {
      for (const sink of sinks) {
        const policy = { mode: sink.capture ?? 'metadata', keepsErrorText: sink.keepsErrorText === true };
        try { sink.toolStarted?.(eventForCapture({ event, ...policy }) as AiTraceToolCall); } catch (error) { reportError({ error, onError: onSinkError }); }
      }
    },
    turnStarted: (input) => {
      for (const sink of sinks) {
        try { sink.turnStarted?.(input); } catch (error) { reportError({ error, onError: onSinkError }); }
      }
    },
    recordPayload: (input) => {
      for (const sink of sinks) {
        try { sink.recordPayload?.(input); } catch (error) { reportError({ error, onError: onSinkError }); }
      }
    },
    flush: async () => {
      await Promise.all(sinks.map(async (sink) => {
        try { await sink.flush?.(); } catch (error) { reportError({ error, onError: onSinkError }); }
      }));
    },
    shutdown: async () => {
      await Promise.all(sinks.map(async (sink) => {
        try { await sink.shutdown?.(); } catch (error) { reportError({ error, onError: onSinkError }); }
      }));
    },
  };
}

type TurnStart = Parameters<NonNullable<AiTraceSink['turnStarted']>>[0];

// Only recorded events count against the event budget and drop total.
export function traceQueueEventCount(item: AiTraceEvent | TurnStart): number {
  return 'kind' in item ? 1 : 0;
}

type Notification =
  | { type: 'event'; value: AiTraceEvent }
  | { type: 'turn'; value: TurnStart }
  | { type: 'tool'; value: AiTraceToolCall }
  | { type: 'payload'; value: AiTracePayloadSizes };

class InvalidAiTraceQueueLimit extends RangeError {
  readonly code = 'INVALID_AI_TRACE_QUEUE_LIMIT';
}

function sendNotification(target: AiTraceSink, item: Notification): void {
  switch (item.type) {
    case 'event': target.record(item.value); break;
    case 'turn': target.turnStarted?.(item.value); break;
    case 'tool': target.toolStarted?.(item.value); break;
    case 'payload': target.recordPayload?.(item.value); break;
  }
}

const DEFAULT_LAZY_SINK_QUEUE = 1_000;

/** Reporting is best effort too: a host logger must never turn a tracing failure into a run failure. */
export function reportError({ error, onError }: { error: unknown; onError: ((error: unknown) => void) | undefined }, _options: Record<string, never> = {}): void {
  try { onError?.(error); } catch { /* Tracing error reporting has no effect on application work. */ }
}

/**
 * A sink usable synchronously while its backend loads asynchronously (hosts build their run
 * lifecycle at module load; a vendor SDK is a dynamic import). Events queue until `load` settles,
 * bounded so a backend that never loads cannot grow memory; overflow drops the oldest event and
 * is counted in `dropped`. A rejected load degrades to noop and is reported once.
 * @param required - Backend factory; synchronous throws and rejected initialization are contained.
 * @param options - Queue bound, load-error reporter, delivery/cleanup error reporter, and
 * `keepsErrorText`, which the host states here because the recorder asks before the backend loads.
 * @returns A guarded sink whose `ready` fulfills after initialization and isolated queued replay.
 * @complexity O(q) replay and overflow eviction for a queue bounded to q events; O(1) live delivery.
 */
export function createLazyAiTraceSink({ load }: { load: () => Promise<AiTraceSink> }, { maxQueued = DEFAULT_LAZY_SINK_QUEUE, keepsErrorText, onLoadError, onSinkError }: { maxQueued?: number; keepsErrorText?: boolean; onLoadError?: (error: unknown) => void; onSinkError?: (error: unknown) => void } = {}): AiTraceSink & { readonly ready: Promise<void>; readonly dropped: () => number } {
  // Invalid limits could leave the queue unbounded while the backend initializes.
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 0) {
    throw new InvalidAiTraceQueueLimit('maxQueued must be a non-negative safe integer');
  }
  let target: AiTraceSink | null = null;
  let queue: Notification[] = [];
  let queuedEvents = 0;
  let dropped = 0;
  function deliver(item: Notification): void {
    if (target) {
      try {
        sendNotification(target, item);
      } catch (error) { reportError({ error, onError: onSinkError }); }
      return;
    }
    // Turn notifications accompany events without consuming the event budget or drop count.
    // Payload notifications follow the same rule. A separate cap bounds all notifications.
    queue.push(item);
    queuedEvents += Number(item.type === 'event');
    while (queuedEvents > maxQueued || queue.length > 2 * maxQueued) {
      const oldest = queue.shift();
      const removedEvents = Number(oldest?.type === 'event');
      queuedEvents -= removedEvents;
      dropped += removedEvents;
    }
  }
  // Invoke load synchronously for existing hosts, but contain a synchronous throw as well as rejection.
  const loading = settleSync({ load });
  const ready = loading.then(
    (sink) => {
      target = sink;
      for (const item of queue) deliver(item);
    },
    (error: unknown) => {
      target = noopAiTraceSink;
      reportError({ error, onError: onLoadError });
    },
  ).finally(() => {
    queue = [];
  });
  return {
    ready,
    ...(keepsErrorText === true ? { keepsErrorText } : {}),
    dropped: () => dropped,
    record: value => deliver({ type: 'event', value }),
    turnStarted: value => deliver({ type: 'turn', value }),
    toolStarted: value => deliver({ type: 'tool', value }),
    recordPayload: value => deliver({ type: 'payload', value }),
    flush: async () => {
      await ready;
      try { await target?.flush?.(); } catch (error) { reportError({ error, onError: onSinkError }); }
    },
    shutdown: async () => {
      await ready;
      try { await target?.shutdown?.(); } catch (error) { reportError({ error, onError: onSinkError }); }
    },
  };
}
