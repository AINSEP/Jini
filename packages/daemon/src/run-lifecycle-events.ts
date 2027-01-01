import { runErrorPayload, safeStderrChunk, heldStderrPiece } from './run-failure.js';
import { fromThrown, keepTextEnd, redactSecrets, redactStandaloneCardNumbers } from '@jini-ai/core/redaction';
import { RUN_PROTOCOL_VERSION, isTerminalRunState } from '@jini-ai/protocol';
import type { RunAgentPayload, RunProtocolEvent } from '@jini-ai/protocol';
import type { EventLog, EventLogEntry } from './event-log.js';
import type { DriverEmittableInput, RunLifecycle, StreamOptions, StreamSubscribeResult } from './run-lifecycle.js';
import type { RunEmitQueue } from './run-emit-queue.js';
import type { RunRecord, createRunLookup } from './run-lifecycle-registry.js';

/**
 * Bridges `@jini-ai/daemon`'s own `EventLogEntry` (`{id, event, data, recordedAt}`) to
 * `@jini-ai/protocol`'s canonical `RunEvent` envelope. `EventLogEntry` carries no `runId` of its
 * own (the log is already scoped by the `runId` parameter every `EventLog` method takes), so
 * this is the one place that stamps it onto the outgoing envelope.
 */
export function toRunEvent({ runId, entry }: { runId: string; entry: EventLogEntry }, _optional = {}): RunProtocolEvent {
  return {
    runId,
    eventId: `${runId}:${entry.id}`,
    opaqueCursor: entry.id,
    protocolVersion: RUN_PROTOCOL_VERSION,
    ts: entry.recordedAt,
    kind: entry.event,
    payload: entry.data,
    durability: 'durable',
  } as RunProtocolEvent;
}

/**
 * `stream()`'s replay-delivery step: sends every already-durable entry to `onEvent`, returning the
 * delivered eventIds so a caller can avoid re-delivering the same event from a different source
 * (buffered live events observed during the replay, a terminal catch-up event). Pure aside from
 * calling the injected `onEvent`.
 */
export function deliverReplayedEvents({ runId, entries, onEvent }: { readonly runId: string; readonly entries: readonly EventLogEntry[]; readonly onEvent: (event: RunProtocolEvent) => void }
): Set<string> {
  const deliveredEventIds = new Set<string>();
  for (const entry of entries) {
    const event = toRunEvent({ runId, entry });
    deliveredEventIds.add(event.eventId);
    onEvent(event);
  }
  return deliveredEventIds;
}

/**
 * Delivers every event in `events` not already present in `deliveredEventIds`, marking each as
 * delivered as it goes. Reused in `stream()` for both the buffered-live-event catch-up and the
 * single terminal-event catch-up, so the "don't double-deliver" bookkeeping lives in one place.
 */
export function deliverUndeliveredEvents({ events, deliveredEventIds, onEvent }: { readonly events: readonly RunProtocolEvent[]; readonly deliveredEventIds: Set<string>; readonly onEvent: (event: RunProtocolEvent) => void }
): void {
  for (const event of events) {
    if (!deliveredEventIds.has(event.eventId)) {
      deliveredEventIds.add(event.eventId);
      onEvent(event);
    }
  }
}

/**
 * Closes out a `stream()` subscription once replay and catch-up delivery are done: a terminal run's
 * subscriber is removed immediately (no further event will ever come), a still-live run's stays
 * registered behind the returned `unsubscribe`. `record` is typed as a plain `{subscribers}` shape
 * for the same exportability reason as {@link armWatchdogIfConfigured}.
 */
export function finishStreamSubscription({ record, subscriber, terminal }: { readonly record: { subscribers: Set<(event: RunProtocolEvent) => void> }; readonly subscriber: (event: RunProtocolEvent) => void; readonly terminal: boolean }
): StreamSubscribeResult {
  if (terminal) {
    record.subscribers.delete(subscriber);
    return { kind: 'ok', unsubscribe: () => {} };
  }
  return { kind: 'ok', unsubscribe: () => record.subscribers.delete(subscriber) };
}

/**
 * A subscriber is a transport-owned callback (e.g. an SSE writer) outside this module's
 * control. One subscriber throwing (a dead socket, a broken client) must never abort the
 * fan-out to the others, nor propagate out through `emit()`/`finish()` into driver code that
 * has nothing to do with that transport — see CR-R1 in
 * `ADS-memory/reports/code-review/CR-backend-coverage-push-2026-07-20.md`.
 */
export function notifySubscribers(record: RunRecord, event: RunProtocolEvent): void {
  for (const subscriber of record.subscribers) {
    try {
      subscriber(event);
    } catch {
      // Isolated by design — see the function doc above.
    }
  }
}

/** Rolling stderr kept until the run ends. Larger than what a failure record shows, so the final mask sees it whole. */
const STDERR_TAIL_CHARS = 16_384;

export function toolRecordedDurableChange(data: unknown): boolean {
  const payload = data as Partial<Extract<RunAgentPayload, { type: 'tool_result' }>> | undefined;
  return payload?.type === 'tool_result' && payload.workSaved === true;
}

function rememberFailure(record: RunRecord, runEvent: RunProtocolEvent) {
  if (runEvent.kind === 'error') {
    if (runEvent.payload.failure) record.lastFailure = runEvent.payload.failure;
    else delete record.lastFailure;
  }
  if (runEvent.kind === 'agent' && ['text_delta', 'thinking_delta', 'tool_use'].includes(runEvent.payload.type)) {
    delete record.lastFailure;
  }
}

export function createRunEventWriter({ eventLog }: { eventLog: EventLog }) {
  return async function appendEvent({ runId, record, event, data }: { runId: string; record: RunRecord; event: string; data: unknown }): Promise<RunProtocolEvent> {
    const stderr = event === 'stderr' ? safeStderrChunk(record, (data as { chunk: string }).chunk) : undefined;
    const entry = await eventLog.append({ runId, event, data: stderr === undefined ? loggedData({ runId, record, event, data }) : { chunk: stderr.shown } });
    if (stderr !== undefined) commitStderr(record, stderr);
    const runEvent = toRunEvent({ runId, entry });
    rememberFailure(record, runEvent);
    // Only a committed canonical tool result can establish that work was saved.
    if (runEvent.kind === 'agent' && toolRecordedDurableChange(runEvent.payload)) record.workSaved = true;
    record.timing?.observe(runEvent, record.readSecrets);
    notifySubscribers(record, runEvent);
    return runEvent;
  };
}

/**
 * An error is masked with the run's exact secrets before it is logged; other data is logged as given.
 * The one exception: a tool result's text is logged with its payment cards masked.
 */
function loggedData({ runId, record, event, data }: { runId: string; record: RunRecord; event: string; data: unknown }): unknown {
  if (event === 'agent') return recordedAgentPayload(record, data as RunAgentPayload);
  if (event !== 'error') return data;
  return runErrorPayload(data as import('@jini-ai/protocol').RunErrorPayload, runId, record.readSecrets === undefined ? [] : record.readSecrets());
}

function recordedAgentPayload(record: RunRecord, data: RunAgentPayload): RunAgentPayload {
  if (data.type !== 'tool_result') return data;
  const result = safeChildThreads(record, data);
  return {
    ...result,
    content: redactStandaloneCardNumbers({ input: result.content }),
    ...(result.errorMessage === undefined ? {} : { errorMessage: redactStandaloneCardNumbers({ input: result.errorMessage }) }),
  };
}

type RecordedToolResult = Extract<RunAgentPayload, { type: 'tool_result' }>;

function safeChildThreads(record: RunRecord, data: RecordedToolResult): RecordedToolResult {
  if (!Array.isArray(data.childThreads)) return data;
  const { childThreads, ...result } = data;
  const exactSecrets = record.readSecrets === undefined ? [] : record.readSecrets();
  if (exactSecrets === undefined) return result;
  const safe = childThreads.flatMap(child => {
    const { threadId, status } = child;
    if (redactSecrets({ input: threadId }, { exactSecrets }) !== threadId) return [];
    const { nativeEventType, nativeEventText } = fromThrown({ error: child }, { exactSecrets, redactCards: true });
    return [{ threadId, ...(status && { status }), ...(nativeEventType && { nativeEventType }), ...(nativeEventText && { nativeEventText }) }];
  });
  return safe.length === 0 ? result : { ...result, childThreads: safe };
}

/** Commit the next hold with the append so a rejected chunk leaves the previous hold intact. */
function commitStderr(record: RunRecord, stderr: ReturnType<typeof safeStderrChunk>): void {
  if (stderr.held === undefined) delete record.heldStderr;
  else record.heldStderr = stderr.held;
  keepStderrTail(record, stderr.kept);
}

function keepStderrTail(record: RunRecord, chunk: string): void {
  record.stderrTail = keepTextEnd({ text: (record.stderrTail ?? '') + chunk, max: STDERR_TAIL_CHARS });
}

/** Logs the stderr still held back, before the run's 'end'. */
export async function flushHeldStderr({ runId, record, eventLog }: { readonly runId: string; readonly record: RunRecord; readonly eventLog: EventLog }): Promise<void> {
  const stderr = heldStderrPiece(record);
  if (stderr === undefined) return;
  const entry = await eventLog.append({ runId, event: 'stderr', data: { chunk: stderr.shown } });
  // A retried finish still needs this piece if the append failed.
  delete record.heldStderr;
  keepStderrTail(record, stderr.kept);
  notifySubscribers(record, toRunEvent({ runId, entry }));
}

/** An event's data as a preparer rewrote it, and how to undo what the rewrite saved if the event is then refused. */
export interface PreparedEmitData {
  readonly data: DriverEmittableInput['data'];
  /** Removes whatever preparing stored (the offload's saved images, if any). Best-effort: it never rejects. */
  readonly discard: () => Promise<void>;
}

/**
 * Rewrites an event's data before it is logged — the tool-result media offload
 * (`tool-result-media-offload.ts`). Absent, `emit` appends exactly what the driver passed.
 */
export type RunEmitDataPreparer = (required: { readonly runId: string; readonly event: string; readonly data: DriverEmittableInput['data'] }) => Promise<PreparedEmitData>;

function terminalRunError({ runId, event }: { readonly runId: string; readonly event: string }): Error {
  return new Error(
    `RunLifecycle: cannot emit "${event}" on terminal run "${runId}" — drivers must stop emitting once finish() has been called`,
  );
}

function assertEmittable({ runId, record, event }: { readonly runId: string; readonly record: RunRecord; readonly event: string }): void {
  if (record.finishPromise || isTerminalRunState({ state: record.status.state })) throw terminalRunError({ runId, event });
}

function noteEmitActivity({ record, event, data }: { readonly record: RunRecord; readonly event: string; readonly data: unknown }): void {
  // Instrumentation does not establish that the child is alive or the provider made progress.
  if (event === 'startup-timing' || event === 'approval-wait' || event === 'approval-evidence') return;
  if (record.watchdog?.observe) record.watchdog.observe({ event, data });
  else record.watchdog?.noteActivity({});
  // The crash watchdog above counts ANY output (the process is alive). The slow-run notice asks
  // a different question — "has the person seen anything new?" — so only `agent` events count.
  // A CLI's raw stdout/stderr (e.g. Claude Code's 30 s `tool_progress` heartbeats during a long
  // tool call) is not rendered, and letting it reset this window meant the notice could never
  // fire during exactly the long, silent tool calls it exists for.
  if (event === 'agent') record.slowRunWatchdog?.noteActivity({});
}

/** With a preparer, an emit may wait on a store write; the run's queue keeps order and keeps 'end' last
 * (see `run-emit-queue.ts`). Exact stderr masking needs the same order without a preparer. */
export interface PreparedEmitDeps {
  readonly prepareData?: RunEmitDataPreparer;
  readonly queue: RunEmitQueue;
}

/**
 * A queued emit, once its turn comes. It was accepted before `finish()` started, so it is refused
 * only once `finish()` has stopped waiting for it (the queue is sealed) or the run is terminal.
 * Refused after preparing, it deletes what preparing saved, so no stored image is left orphaned.
 */
async function emitPrepared({ runId, record, input, appendEvent, prepared }: {
  readonly runId: string; readonly record: RunRecord; readonly input: DriverEmittableInput;
  readonly appendEvent: ReturnType<typeof createRunEventWriter>; readonly prepared: PreparedEmitDeps;
}): Promise<RunProtocolEvent> {
  const { queue, prepareData } = prepared;
  const refused = () => queue.isSealed(record) || isTerminalRunState({ state: record.status.state });
  if (refused()) throw terminalRunError({ runId, event: input.event });
  const preparedData = prepareData && await prepareData({ runId, event: input.event, data: input.data });
  if (refused()) {
    await preparedData?.discard();
    throw terminalRunError({ runId, event: input.event });
  }
  noteEmitActivity({ record, event: input.event, data: input.data });
  // Checked and started in one synchronous step, so a seal cannot slip between them.
  return queue.appending(record, () => appendEvent({ runId, record, event: input.event, data: preparedData ? preparedData.data : input.data }));
}

export function createRunEmitMethod({ requireRun, appendEvent, prepared }: { requireRun: ReturnType<typeof createRunLookup>; appendEvent: ReturnType<typeof createRunEventWriter>; prepared: PreparedEmitDeps }): RunLifecycle["emit"] {
  return async function emit({ runId, input }: { readonly runId: string; readonly input: DriverEmittableInput }): Promise<RunProtocolEvent> {
    const record = requireRun(runId);
    await record.startPromise;
    // An emit called after finish() is refused at once, queued or not: drivers must stop emitting then.
    assertEmittable({ runId, record, event: input.event });
    return prepared.queue.enqueue(record, () => emitPrepared({ runId, record, input, appendEvent, prepared }));
  };
}

export function createRunStreamMethod({ runs, eventLog }: { runs: Map<string, RunRecord>; eventLog: EventLog }): RunLifecycle["stream"] {
  return async function stream({ runId, onEvent }: { readonly runId: string; readonly onEvent: (event: RunProtocolEvent) => void }, options: StreamOptions = {}
  ): Promise<StreamSubscribeResult> {
    const record = runs.get(runId);
    if (!record) {
      return { kind: 'unknown-run' };
    }
    await record.startPromise;
    // Subscribe before awaiting the durable replay. Any event appended while the replay query is
    // in flight is buffered, then delivered after the replay entries, so a reconnect cannot lose
    // the narrow replay→subscribe interval or observe the live event ahead of older history.
    // Serialized appends leave at most one committed write awaiting notification. Its cursor
    // can already be the replay tail (or the reconnect cursor when replay is empty).
    let lastCursor = options.afterCursor;
    const deliver = (event: RunProtocolEvent) => {
      lastCursor = event.opaqueCursor;
      onEvent(event);
    };
    let replaying = true;
    const bufferedLiveEvents: RunProtocolEvent[] = [];
    const subscriber = (event: RunProtocolEvent) => {
      if (event.opaqueCursor === lastCursor) return;
      if (replaying) bufferedLiveEvents.push(event);
      else deliver(event);
    };
    record.subscribers.add(subscriber);
    try {
      const replay = await eventLog.replay({ runId: runId, afterCursor: options.afterCursor ?? null });
      if (replay.kind !== 'ok') {
        record.subscribers.delete(subscriber);
        return replay;
      }
      const deliveredEventIds = deliverReplayedEvents({ runId: runId, entries: replay.entries, onEvent: deliver });
      deliverUndeliveredEvents({ events: bufferedLiveEvents, deliveredEventIds, onEvent: deliver });
      bufferedLiveEvents.length = 0;
      replaying = false;

      const terminal = isTerminalRunState({ state: record.status.state });
      if (terminal && record.terminalEndEntry) {
        deliverUndeliveredEvents({ events: [toRunEvent({ runId, entry: record.terminalEndEntry })], deliveredEventIds: deliveredEventIds, onEvent: onEvent });
      }

      return finishStreamSubscription({ record: record, subscriber: subscriber, terminal: terminal });
    } catch (error) {
      // Subscription is installed before durable replay to close the replay→live race. Any
      // replay I/O or consumer callback failure must therefore remove it before propagating.
      record.subscribers.delete(subscriber);
      throw error;
    }
  };
}
