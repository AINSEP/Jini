/**
 * @file Folds a flood of identical quick successes into one row without breaking a trace: a kept trace
 * is complete, and a trace is folded only as a whole.
 *
 * - A local root (a request, or a span with no parent) is counted by name across the process. The first
 *   10 quick successes of a minute are saved one by one; later ones are counted, with all they ran.
 * - Under a saved or unknown parent, the first 10 quick successes of each key are saved and the rest
 *   become one row under that same parent, when it ends or the minute does.
 * - A folded row has `repeat.count`, `repeat.total_ms` and `repeat.max_ms`, and stands for that many calls.
 * - Failed or slow work, AI runs, tool calls, budget cuts and errors are never folded, and they save
 *   the whole trace they happen in.
 */
import { SLOW_WORK_MS, type TraceIds } from '@jini-ai/core/contracts/observability';
import type { OpenSqliteTraceDatabase, SpanEnd, SpanStart } from './contract.js';
import { allEnded, createHeldTraces, type HeldSpan } from './held-traces.js';
import { createTallies, outcomeKey, startKey, type SpanWriter, type Tallies } from './repeat-tallies.js';
import type { SqliteTraceStore } from './store.js';

export type { SpanWriter } from './repeat-tallies.js';
/** The ids a saved row names, when it names any. */
type SpanRef = { readonly traceId?: string | undefined; readonly spanId?: string | undefined };
/** `keep` saves the held trace that the given ids belong to. */
export type FoldingWriter = SpanWriter & { keep(required: SpanRef): void };

const SAVED_PER_MINUTE = 10;
/** How many saved starts and lost span ids are remembered; the oldest go first. */
const MAX_REMEMBERED = 10_000;
const FOLDED_KINDS: ReadonlySet<string> = new Set(['http.request', 'db.query', 'http.outbound', 'operation']);

/** One folding writer: the port that writes through the store with this `close`. */
interface Holder {
  readonly close: SqliteTraceStore['close'];
  /** Writes the starts and counts still in memory. */
  writeAll(): void;
  /** Saves the held trace these ids belong to. True when the span itself will never have a row. */
  link(ids: SpanRef): boolean;
}
/** By database opener: the stores of one host share one, so an AI sink with its own store still finds
 * the port's held traces. */
const holders = new WeakMap<OpenSqliteTraceDatabase, Set<Holder>>();
/** The opener of each store, by its `close`, so a copy of the store object still finds it. */
const openers = new WeakMap<SqliteTraceStore['close'], OpenSqliteTraceDatabase>();
/** Stores that have closed, by their `close`. Nothing is held or counted for them any more. */
const closed = new WeakSet<SqliteTraceStore['close']>();

function holdersOf(close: SqliteTraceStore['close']): Iterable<Holder> {
  const open = openers.get(close);
  return (open === undefined ? undefined : holders.get(open)) ?? [];
}

function addHolder(holder: Holder): void {
  const open = openers.get(holder.close);
  if (open !== undefined && !closed.has(holder.close)) holders.set(open, (holders.get(open) ?? new Set()).add(holder));
}

/** The store calls it before it clears. */
export function writeHeldSpans({ close }: Pick<SqliteTraceStore, 'close'>): void {
  for (const holder of holdersOf(close)) if (holder.close === close) holder.writeAll();
}

/** The store calls it as it closes: the last write, then its holders are forgotten and later work goes
 * straight to the store. */
export function closeHeldSpans({ close }: Pick<SqliteTraceStore, 'close'>): void {
  writeHeldSpans({ close });
  closed.add(close);
  const open = openers.get(close);
  const known = open === undefined ? undefined : holders.get(open);
  for (const holder of known ?? []) if (holder.close === close) known?.delete(holder);
}

/** A store whose saved errors and AI runs never point at a span that folding holds back or dropped. */
export function linkingHeldTraces<Store extends SqliteTraceStore>(
  { store, open }: { readonly store: Store; readonly open: OpenSqliteTraceDatabase },
): Store {
  openers.set(store.close, open);
  const lost = (ids: SpanRef): boolean => {
    let gone = false;
    // Every holder must be asked, since asking is what saves its trace.
    for (const holder of holdersOf(store.close)) gone = holder.link(ids) || gone;
    return gone;
  };
  return {
    ...store,
    // Read the current capture window instead of taking a snapshot when the store opens.
    get capture() { return store.capture; },
    recordError: input => store.recordError(lost(input) ? { ...input, spanId: undefined } : input),
    recordAiTrace: ({ event }) => {
      if (event.kind !== 'run_started' || event.parentTrace === undefined || !lost(event.parentTrace)) return store.recordAiTrace({ event });
      const { parentTrace: _lost, ...unlinked } = event;
      return store.recordAiTrace({ event: unlinked });
    },
  };
}

function isLocalRoot({ kind, parentSpanId }: SpanStart): boolean {
  return kind === 'http.request' || parentSpanId === null;
}

/** Where a call is counted: under the held call it runs in, else across the process for a local root,
 * else under its parent only. */
function scopeOf(start: SpanStart, held?: HeldSpan): string {
  return held?.start.spanId ?? (isLocalRoot(start) ? '' : start.parentSpanId ?? '');
}

function isQuickSuccess(start: SpanStart, end: SpanEnd): boolean {
  return !end.failed && end.errorType === undefined && end.errorMessage === undefined
    && end.endedAt - start.startedAt <= SLOW_WORK_MS;
}

function isFoldable({ kind, name, testRunName }: SpanStart): boolean {
  // Tool calls are part of an AI run's record.
  // Per-test assertions also need individual calls even in a burst of identical work.
  return testRunName === undefined && FOLDED_KINDS.has(kind) && !(kind === 'operation' && name === 'tool.call');
}

function forgetOldest(entries: { readonly size: number; keys(): IterableIterator<string>; delete(key: string): boolean }): void {
  const oldest = entries.size > MAX_REMEMBERED ? entries.keys().next().value : undefined;
  if (oldest !== undefined) entries.delete(oldest);
}

/** A held call has ended: the unit is saved, or counted, or this part of it waits for the rest. */
function settle(traces: ReturnType<typeof createHeldTraces>, tallies: Tallies, span: HeldSpan, end: SpanEnd): void {
  span.end = end;
  if (!isQuickSuccess(span.start, end)) return traces.write(span);
  const scopeId = scopeOf(span.start, span.parent);
  const repeat = tallies.count(scopeId, outcomeKey(span.start, end));
  if (repeat > SAVED_PER_MINUTE && allEnded(span)) return traces.fold(span, scopeId);
  // A call inside a held one is saved or counted with it.
  if (span.parent === undefined) traces.write(span);
}

/**
 * The store's span writes with repeats folded. A process that dies loses at most the counts of the
 * running minute and calls younger than `SLOW_WORK_MS`.
 * @complexity O(1) per call, plus the size of a held trace once. Memory is bounded by the caps.
 */
export function foldRepeatedSpans({ store, mintIds }: { readonly store: SqliteTraceStore; readonly mintIds: () => TraceIds }): FoldingWriter {
  /** Saved at their start and not ended: their outcome still has to be counted. */
  const saved = new Map<string, SpanStart>();
  /** Spans with no row, so later work does not name them. */
  const lost = new Set<string>();
  const markLost = (spanId: string): void => { lost.add(spanId); forgetOldest(lost); };
  const tallies = createTallies({ writer: store, mintIds, isHeld: spanId => traces.get(spanId) !== undefined });
  const traces = createHeldTraces({ writer: store, tallies, markLost });

  function keep({ traceId, spanId }: SpanRef): void {
    const span = spanId === undefined ? undefined : traces.get(spanId);
    if (span !== undefined) return traces.write(span);
    // The named span may be folded already, inside a call that is still held.
    if (traceId !== undefined) traces.writeWhere(start => start.traceId === traceId);
  }
  addHolder({
    close: store.close,
    writeAll: () => { traces.writeWhere(() => true); tallies.endMinute(); },
    link: ids => { keep(ids); return ids.spanId !== undefined && lost.has(ids.spanId); },
  });

  return {
    keep,
    recordSpan(given): void {
      if (closed.has(store.close)) return store.recordSpan(given);
      const orphaned = given.parentSpanId !== null && lost.has(given.parentSpanId);
      const start = orphaned ? { ...given, parentSpanId: null } : given;
      const parent = start.parentSpanId === null ? undefined : traces.get(start.parentSpanId);
      const scopeId = scopeOf(start, parent);
      if (!isFoldable(start)) {
        if (parent !== undefined) traces.write(parent);
        return store.recordSpan(start);
      }
      const seen = tallies.count(scopeId, startKey(start));
      // Inside a held call everything waits for it; otherwise only a repeat is held back.
      if (parent !== undefined || seen > SAVED_PER_MINUTE) return traces.hold(start, parent);
      saved.set(start.spanId, start);
      forgetOldest(saved);
      store.recordSpan(start);
    },
    finishSpan(end): void {
      if (closed.has(store.close)) return store.finishSpan(end);
      const span = traces.get(end.spanId);
      if (span !== undefined) return settle(traces, tallies, span, end);
      const start = saved.get(end.spanId);
      saved.delete(end.spanId);
      if (start !== undefined && isQuickSuccess(start, end)) tallies.count(scopeOf(start), outcomeKey(start, end));
      store.finishSpan(end);
      // Calls folded under it are written with it.
      tallies.write(end.spanId);
    },
    discardSpan(required): void {
      if (closed.has(store.close)) return store.discardSpan(required);
      const span = traces.get(required.spanId);
      // A held start has no row to remove.
      if (span !== undefined) return traces.drop(span);
      saved.delete(required.spanId);
      markLost(required.spanId);
      tallies.merge(required.spanId, '');
      store.discardSpan(required);
    },
  };
}
