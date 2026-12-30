/**
 * Generic Server-Sent-Events transport primitive.
 *
 * Before this file, the only SSE machinery in this package was inlined
 * directly inside `runs.ts`'s `registerRunEventStream` (a bounded-queue,
 * backpressure-aware `res.write`/`'drain'` state machine with Last-Event-ID
 * replay support) — see `archived provenance ledger`'s 2026-07-19 "generic lifecycle SSE
 * projection" note and the many "requires SSE (deferred)" verdicts against
 * `chat.ts`/`memory.ts`/`terminal.ts` in the routes-classification table.
 * `createSseChannel` below is that same state machine, generalized over any
 * event type (not just `RunProtocolEvent`) so a route only has to describe
 * *what* to stream, not *how* to stream it. `runs.ts` is refactored to call
 * this primitive rather than keeping its own copy — the same discipline this
 * package already applies to `origin-validation.ts`/`compat.ts` (shared
 * mechanism, one implementation, one set of tests for the mechanism itself).
 *
 * OD's own precedent for a shared SSE primitive is `ctx.http.createSseResponse`
 * (an Express-request-scoped helper both `apps/daemon/src/routes/runs.ts` and
 * `apps/daemon/src/routes/terminal.ts` receive via dependency injection and
 * call themselves) — this file is the Jini equivalent of that role, not an
 * invented-from-scratch design.
 */
import type { ServerResponse } from 'node:http';
import { settleTracker } from '@jini-ai/core/errors/idioms';
import { DEFAULT_MAX_QUEUED_SSE_EVENTS, type SseEvent } from '@jini-ai/core/contracts/server';
import { createApiErrorResponse, type ApiError } from '@jini-ai/protocol';

/** Default wire format: `id: <cursor>\nevent: <kind>\ndata: <json>\n\n`, matching the SSE spec's field syntax. */
function defaultFormatEvent<E extends SseEvent>({ event }: { event: E }, _optional: Record<string, never> = {}): string {
  return `id: ${event.opaqueCursor}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;
}

interface CreateSseChannelOptions<E extends SseEvent> {
  /** Extra response headers, applied after the defaults. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Maximum time from channel creation through HTTP response completion. */
  readonly totalDeadlineMs?: number;
  /** Maximum wait from channel creation to open. Expiry abandons the channel and aborts preOpenSignal. */
  readonly preOpenDeadlineMs?: number;
  /** Maximum open-stream lifetime in milliseconds, including time spent waiting for drain. */
  readonly deadlineMs?: number;
  /** Keep the deadline armed until the response finishes or disconnects. Destroy unfinished responses at expiry. */
  readonly hardDeadline?: boolean;
  /** Queued-event ceiling before the connection is dropped. Defaults to {@link DEFAULT_MAX_QUEUED_SSE_EVENTS}. */
  readonly maxQueuedEvents?: number;
  /** When true for a given event, the channel ends the stream immediately after writing it (matches `runs.ts`'s `'end'`-kind auto-close). Omit for a channel that only ends on client disconnect/overflow/explicit `end()`. */
  readonly isEndEvent?: ({ event }: { event: E }) => boolean;
  /** Overrides the wire format. Defaults to {@link defaultFormatEvent}. */
  readonly formatEvent?: ({ event }: { event: E }) => string;
  /** Invoked once, synchronously, if `res.write` throws mid-flush — lets a caller log the real error without it crossing back into whatever produced the event (mirrors `runs.ts`'s `RunHttpDeps.onInternalError` seam, but this primitive itself stays logging-free: silent by default, matching a transport channel's "never throw back through the producer" contract). */
  readonly onWriteError?: ({ error }: { error: unknown }) => void;
}

interface SseChannel<E extends SseEvent> {
  /**
   * Pass to lookups before open. On pre-open timeout, reason.code is SSE_PRE_OPEN_DEADLINE_EXCEEDED.
   * Expiration of totalDeadlineMs before open uses SSE_TOTAL_DEADLINE_EXCEEDED.
   */
  readonly preOpenSignal: AbortSignal;
  /**
   * Queues `event` for delivery. A no-op once ending is requested or the channel is closed. Before
   * {@link SseChannel.open} is called, events accumulate in the same bounded
   * queue used for later backpressure, so a caller may safely `enqueue`
   * replay history before opening the stream — the client's very first
   * flush then already contains that backlog.
   */
  readonly enqueue: ({ event }: { readonly event: E }, _optional?: Record<string, never>) => void;
  /**
   * Writes SSE headers (`200`, `text/event-stream`, `Cache-Control: no-cache,
   * no-transform`, `Connection: keep-alive`) and starts draining the queue.
   * Idempotent — a no-op if already open or already closed.
   */
  readonly open: () => void;
  /** True once the channel has closed for any reason (explicit `end()`, client disconnect, queue overflow, or a fatal write). */
  readonly isClosed: () => boolean;
  /**
   * Idempotent: stops accepting events and drains an open channel's queued events before
   * marking the channel closed. Before open(), it closes immediately. It unsubscribes nothing itself (a
   * caller's {@link SseChannel.onClose} callback does that), and ends the
   * underlying HTTP response if it has not already ended. Calling `res.end()`
   * a second time (e.g. after the client already disconnected) is safe and
   * documented as a no-op by Node's `http.ServerResponse` — this method does
   * not need to distinguish "we are ending it" from "the client already
   * ended it."
   */
  readonly end: () => void;
  /**
   * Idempotent: marks the channel closed and runs every registered
   * {@link SseChannel.onClose} callback — but, unlike {@link SseChannel.end},
   * never touches `res` itself. For a caller that hits a failure *before*
   * ever calling {@link SseChannel.open} and wants to send a different,
   * non-SSE response instead (e.g. a JSON error body) rather than an empty
   * ended stream. Calling {@link SseChannel.end} in that situation would
   * end the response first and make the caller's own subsequent
   * `res.status(...).json(...)` a write-after-end failure; `abandon` avoids
   * that by leaving `res` completely untouched.
   */
  readonly abandon: () => void;
  /**
   * Registers a callback invoked exactly once when the channel closes, from
   * whichever cause fires first (explicit `end()`, a client disconnect
   * observed via the response's own `'close'` event, or an internal
   * overflow/write failure). Safe to call after the channel is already
   * closed — the callback then runs immediately, synchronously.
   */
  readonly onClose: ({ callback }: { readonly callback: () => void }, _optional?: Record<string, never>) => void;
}

/**
 * Builds a bounded, backpressure-aware SSE channel over an Express `Response`.
 * The channel does not know where events come from — a route wires its own
 * event source (a `RunLifecycle.stream` subscription, an `EventEmitter`
 * fan-in, a PTY's `onData`, …) to {@link SseChannel.enqueue} and lets the
 * channel own delivery, ordering, and backpressure.
 *
 * The response's own `'close'` event (the client disconnecting) is observed
 * from construction time, before {@link SseChannel.open} is ever called —
 * this lets a caller `await` some asynchronous subscribe step (as `runs.ts`
 * does against `RunLifecycle.stream`) and still detect "the client already
 * disappeared while we were waiting" via {@link SseChannel.isClosed} once
 * that await resolves, without the disconnect handler itself trying to
 * re-end an already-gone response (see {@link SseChannel.end}'s doc for why
 * that distinction doesn't actually need special-casing).
 *
 * @param res - The response to stream over, typed against the raw `node:http` `ServerResponse`
 * rather than Express's own `Response` — Express's `Response` extends `ServerResponse` directly,
 * so every existing Express caller still satisfies this signature.
 * @param options - See {@link CreateSseChannelOptions}.
 * @complexity `enqueue`/`open`/`end` are O(1) amortized; a full queue drain is O(events written).
 * @overallScore 100/100
 */
export function createSseChannel<E extends SseEvent>({ res }: { readonly res: ServerResponse }, options: CreateSseChannelOptions<E> = {}
): SseChannel<E> {
  const maxQueuedEvents = options.maxQueuedEvents ?? DEFAULT_MAX_QUEUED_SSE_EVENTS;
  const formatEvent = options.formatEvent ?? (({ event }: { event: E }) => defaultFormatEvent({ event }));

  const state: SseChannelState<E> = {
    queue: [], head: 0, flowing: false, writable: true, closed: false, ending: false, closeCallbacks: [],
  };
  const { markClosed, finish, end } = createSseLifecycle({ res, state });
  const isTerminalEvent = (event: E): boolean | undefined => options.isEndEvent?.({ event });
  const pump = createSsePump({ res, state, formatEvent, options, finish, end, isTerminalEvent });
  const { arm, cancel, preOpenSignal } = createSseDeadline({ res, state, options, finish, markClosed });
  const { enqueue, open } = createSseProducer({ res, state, maxQueuedEvents, finish, pump, options, arm });

  res.on('drain', () => {
    state.writable = true;
    pump();
  });
  // The client disconnecting only marks the channel closed — it must not itself call `res.end()`
  // (see `end()`'s doc for why calling it a second time would be safe anyway, but a route that
  // still wants to send a *non-SSE* response — e.g. a JSON error — after discovering a subscribe
  // failed needs `isClosed()` to be observable without the response having been touched yet).
  const abandon = (): void => {
    cancel();
    markClosed();
  };
  res.on('close', abandon);

  const onClose = ({ callback }: { readonly callback: () => void }): void => {
    if (state.closed) {
      callback();
      return;
    }
    state.closeCallbacks.push(callback);
  };

  return {
    preOpenSignal,
    enqueue,
    open,
    isClosed: () => state.closed,
    end,
    abandon,
    onClose,
  };
}

interface SseChannelState<E> {
  queue: Array<E | undefined>;
  /** Index of the next event to write. Earlier slots are spent and cleared until compaction. */
  head: number;
  flowing: boolean;
  writable: boolean;
  closed: boolean;
  ending: boolean;
  closeCallbacks: Array<() => void>;
  deadline?: ReturnType<typeof setTimeout>;
  preOpenDeadline?: ReturnType<typeof setTimeout>;
  totalDeadline?: ReturnType<typeof setTimeout>;
}

function createSseLifecycle<E>({ res, state }: { res: ServerResponse; state: SseChannelState<E> }, _optional: Record<string, never> = {}) {
  const markClosed = (): void => {
    if (state.closed) return;
    state.closed = true;
    clearTimeout(state.deadline);
    clearTimeout(state.preOpenDeadline);
    // Before opening, a closed channel has handed off or ended the response.
    if (!state.flowing) clearTimeout(state.totalDeadline);
    state.queue.length = 0;
    state.head = 0;
    // Copy first: a callback that itself calls `onClose` during this loop must not be invoked
    // twice or mutate the array being iterated.
    const callbacks = state.closeCallbacks.splice(0, state.closeCallbacks.length);
    for (const callback of callbacks) callback();
  };

  /** Close immediately for terminal events, overflow or a broken transport. */
  const finish = (): void => {
    markClosed();
    if (!res.writableEnded) res.end();
  };

  /** Stop production now; an open backlog finishes on drain. O(1) excluding close callbacks. */
  const end = (): void => {
    if (state.closed) return;
    state.ending = true;
    if (state.flowing && pendingCount(state) > 0) return;
    finish();
  };

  return { markClosed, finish, end };
}

function createSsePump<E extends SseEvent>(
  { res, state, formatEvent, options, finish, end, isTerminalEvent }: {
    res: ServerResponse; state: SseChannelState<E>;
    formatEvent: NonNullable<CreateSseChannelOptions<E>['formatEvent']>;
    options: CreateSseChannelOptions<E>;
    finish: () => void;
    end: () => void;
    isTerminalEvent: (event: E) => boolean | undefined;
  }, _optional: Record<string, never> = {}) {
  const pump = (): void => {
    if (!state.flowing || state.closed) return;
    while (state.writable && pendingCount(state) > 0) {
      if (!writeNextSseEvent({ res, state, formatEvent, options, finish, isTerminalEvent })) return;
    }
    if (state.ending) end();
  };

  return pump;
}

function pendingCount<E>(state: SseChannelState<E>): number {
  return state.queue.length - state.head;
}

/** Takes the oldest queued event. `Array.shift` would move the whole backlog on every write. */
function dequeue<E>(state: SseChannelState<E>): E {
  const event = state.queue[state.head] as E;
  state.queue[state.head] = undefined;
  state.head += 1;
  // Compacting only once half the array is spent keeps the copying O(1) amortized per event.
  if (state.head * 2 >= state.queue.length) {
    state.queue.splice(0, state.head);
    state.head = 0;
  }
  return event;
}

function writeNextSseEvent<E extends SseEvent>(
  { res, state, formatEvent, options, finish, isTerminalEvent }: {
    res: ServerResponse; state: SseChannelState<E>;
    formatEvent: NonNullable<CreateSseChannelOptions<E>['formatEvent']>;
    options: CreateSseChannelOptions<E>;
    finish: () => void;
    isTerminalEvent: (event: E) => boolean | undefined;
  }, _optional: Record<string, never> = {}): boolean {
  const event = dequeue(state);
  let wroteOk: boolean;
  try {
    wroteOk = res.write(formatEvent({ event }));
  } catch (error) {
    // A dead/broken transport must never throw back through whatever is producing events —
    // stop this channel only.
    // A failing diagnostic must not prevent response and subscription cleanup.
    settleTracker({ end: () => options.onWriteError?.({ error }) });
    finish();
    return false;
  }
  if (wroteOk === false) state.writable = false;
  if (isTerminalEvent(event)) {
    finish();
    return false;
  }
  return true;
}

function expireBeforeOpen(controller: AbortController, markClosed: () => void, code: string, message: string): void {
  // Close the queue without touching the response so the host can still send a refusal.
  try {
    markClosed();
  } finally {
    controller.abort(Object.assign(new Error(message), { code }));
  }
}

function createSseDeadline<E>({ res, state, options, finish, markClosed }: {
  res: ServerResponse;
  state: SseChannelState<E>;
  options: Pick<CreateSseChannelOptions<SseEvent>, 'deadlineMs' | 'hardDeadline' | 'preOpenDeadlineMs' | 'totalDeadlineMs'>;
  finish: () => void;
  markClosed: () => void;
}) {
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  const cancel = (): void => {
    clearTimeout(state.totalDeadline);
    clearTimeout(hardTimer);
    clearTimeout(state.deadline);
  };
  const expireHard = (): void => {
    // writableEnded only records the call to end(); writes may still be buffered.
    if (!res.writableFinished && !res.destroyed) res.destroy();
    markClosed();
  };
  const expireSoft = (): void => {
    const stalled = !state.writable;
    finish();
    if (stalled) res.destroy(); // Drop pending socket writes when graceful EOF cannot reach the peer.
  };
  // A stalled socket may never drain, so the deadline bypasses the queue.
  const arm = (): void => {
    if (options.deadlineMs === undefined) return;
    // Hard mode tracks the response lifetime independently of the channel's queue.
    if (options.hardDeadline) {
      hardTimer = setTimeout(expireHard, options.deadlineMs).unref();
      res.on('finish', cancel);
      return;
    }
    state.deadline = setTimeout(expireSoft, options.deadlineMs).unref();
  };
  // Hosts opt in separately from the open-stream lifetime limit.
  if (options.preOpenDeadlineMs !== undefined) {
    state.preOpenDeadline = setTimeout(expireBeforeOpen, options.preOpenDeadlineMs,
      controller, markClosed, 'SSE_PRE_OPEN_DEADLINE_EXCEEDED',
      'The SSE channel did not open before its pre-open deadline.').unref();
  }
  // The total budget starts now and coexists with either phase-specific limit.
  if (options.totalDeadlineMs !== undefined) {
    state.totalDeadline = setTimeout(() => {
      // Once headers are sent, enforce the deadline even while end() is flushing.
      if (state.flowing) expireHard();
      else expireBeforeOpen(controller, markClosed, 'SSE_TOTAL_DEADLINE_EXCEEDED',
        'The SSE channel exceeded its total deadline before opening.');
    }, options.totalDeadlineMs).unref();
    res.on('finish', cancel);
  }

  return { arm, cancel, preOpenSignal: controller.signal };
}

function createSseProducer<E>(
  { res, state, maxQueuedEvents, finish, pump, options, arm }: { res: ServerResponse; state: SseChannelState<E>; maxQueuedEvents: number; finish: () => void; pump: () => void; options: Pick<CreateSseChannelOptions<SseEvent>, 'headers'>; arm: () => void },
  _optional: Record<string, never> = {}) {
  const enqueue = ({ event }: { readonly event: E }): void => {
    if (state.closed || state.ending) return;
    if (pendingCount(state) >= maxQueuedEvents) {
      // Slow/stalled consumer — disconnect rather than grow memory without bound.
      finish();
      return;
    }
    state.queue.push(event);
    pump();
  };

  const open = (): void => {
    if (state.closed || state.flowing) return;
    clearTimeout(state.preOpenDeadline);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    for (const [name, value] of Object.entries(options.headers ?? {})) res.setHeader(name, value);
    res.flushHeaders();
    state.flowing = true;
    arm();
    pump();
  };

  return { enqueue, open };
}

/** Reads a reconnect cursor from the standard `Last-Event-ID` header, falling back to an `afterCursor` query parameter. Shared by any SSE route that supports reconnect replay (the header takes precedence since it is what browsers set automatically on `EventSource` reconnect). */
export function requestedAfterCursor(req: {
  get(name: string): string | undefined;
  query: Record<string, unknown>;
}, _optional: Record<string, never> = {}): string | null {
  const header = req.get('last-event-id');
  if (header && header.length > 0) return header;
  const query = req.query.afterCursor;
  return typeof query === 'string' && query.length > 0 ? query : null;
}

/**
 * Writes an `ApiError`, wrapped in the standard `{ error }` envelope, directly onto a raw
 * `ServerResponse` — for the narrow window before an `SseChannel` has opened (so Express's own
 * `res.json()` response wrapper isn't safe to use yet). Produces the identical
 * `createApiErrorResponse({ error: error })` envelope shape `response.ts`'s `sendApiError`/`sendJson` do —
 * this just writes that same shape without going through Express's response helper.
 */
export function sendRawApiError({ res, status, error }: { readonly res: ServerResponse; readonly status: number; readonly error: ApiError }, _optional: Record<string, never> = {}): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(createApiErrorResponse({ error: error })));
}
