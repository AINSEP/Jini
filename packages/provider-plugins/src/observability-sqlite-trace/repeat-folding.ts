/**
 * @file Folds a flood of identical quick successes into one row. Per kind, name and outcome the first
 * few calls of a minute are saved one by one; later ones are only counted, and the minute ends with one
 * span carrying `repeat.count`, `repeat.total_ms` and `repeat.max_ms`. Nothing is written and then
 * removed: a call that may be folded stays in memory until it ends, fails, or is open too long to lose.
 * AI runs, tool calls, budget cuts, errors, and failed or slow work are never folded.
 */
import { SLOW_WORK_MS, type OperationAttributes } from '@jini-ai/core/contracts/observability';
import type { SpanEnd, SpanStart } from './contract.js';
import type { SqliteTraceStore } from './store.js';

export type SpanWriter = Pick<SqliteTraceStore, 'recordSpan' | 'finishSpan' | 'discardSpan'>;

const SAVED_PER_MINUTE = 10;
const MINUTE_MS = 60_000;
/** Past these, work is written as it arrives, so names that never repeat cannot grow memory. */
const MAX_KEYS = 2_000;
const MAX_OPEN = 10_000;
const FOLDED_KINDS: ReadonlySet<string> = new Set(['http.request', 'db.query', 'http.outbound', 'operation']);
/** What timing reads group by. Attributes that belong to one call are not kept on a folded row. */
const GROUP_ATTRIBUTES = ['http.method', 'http.route', 'http.status_code', 'db.system', 'db.operation', 'db.table'] as const;

/** A span that has not ended. `timer` is set while its start is only in memory. */
interface OpenSpan { start: SpanStart; timer?: NodeJS.Timeout | undefined }

/** The calls folded under one key this minute. `start` and `end` are the latest one's. */
interface Folded { start: SpanStart; end: SpanEnd; count: number; totalMs: number; maxMs: number }

/** Writers holding rows back, by the store's `close`, so a copy of the store object still finds them. */
const holders = new WeakMap<SqliteTraceStore['close'], Set<() => void>>();

/** Writes the starts and counts still in memory. The store calls it before it closes or clears. */
export function writeHeldSpans({ close }: Pick<SqliteTraceStore, 'close'>): void {
  for (const write of holders.get(close) ?? []) write();
}

function groupAttributes(end: SpanEnd): OperationAttributes {
  const attributes = end.attributes ?? {};
  return Object.fromEntries(GROUP_ATTRIBUTES.flatMap(key => attributes[key] === undefined ? [] : [[key, attributes[key]]]));
}

function writeFolded(writer: SpanWriter, { start, end, count, totalMs, maxMs }: Folded): void {
  const attributes = groupAttributes(end);
  const name = end.name ?? start.name;
  // It stands for many calls, so it hangs under none of their parents.
  writer.recordSpan({ ...start, parentSpanId: null, name, attributes });
  writer.finishSpan({
    spanId: start.spanId, name, outcome: end.outcome, failed: false, endedAt: start.startedAt + maxMs,
    attributes: { ...attributes, 'repeat.count': count, 'repeat.total_ms': totalMs, 'repeat.max_ms': maxMs },
  });
}

/** One minute's counts, started by its first call and written out when it is over. */
function createMinute(writer: SpanWriter) {
  const counts = new Map<string, number>();
  const folded = new Map<string, Folded>();
  let timer: NodeJS.Timeout | undefined;
  function close(): void {
    clearTimeout(timer);
    timer = undefined;
    const groups = [...folded.values()];
    counts.clear();
    folded.clear();
    for (const group of groups) writeFolded(writer, group);
  }
  return {
    close,
    /** How many times this key came up this minute, or 0 when there are too many keys to add it. */
    count(key: string): number {
      const next = (counts.get(key) ?? 0) + 1;
      if (next === 1 && counts.size >= MAX_KEYS) return 0;
      counts.set(key, next);
      if (timer === undefined) {
        timer = setTimeout(close, MINUTE_MS);
        timer.unref();
      }
      return next;
    },
    fold(key: string, start: SpanStart, end: SpanEnd): void {
      const duration = end.endedAt - start.startedAt;
      const prior = folded.get(key) ?? { count: 0, totalMs: 0, maxMs: 0 };
      folded.set(key, { start, end, count: prior.count + 1, totalMs: prior.totalMs + duration, maxMs: Math.max(prior.maxMs, duration) });
    },
  };
}

function isQuickSuccess(start: SpanStart, end: SpanEnd): boolean {
  return !end.failed && end.errorType === undefined && end.errorMessage === undefined
    && end.endedAt - start.startedAt <= SLOW_WORK_MS;
}

/** The name is not enough for a query, which is told apart by its operation and table. */
function outcomeKey(start: SpanStart, end: SpanEnd): string {
  return JSON.stringify(['end', start.kind, end.name ?? start.name, end.outcome, groupAttributes(end)]);
}

function isFoldable({ kind, name }: SpanStart): boolean {
  // Tool calls are part of an AI run's record.
  return FOLDED_KINDS.has(kind) && !(kind === 'operation' && name === 'tool.call');
}

/**
 * The store's span writes with repeats folded. A process that dies loses at most the counts of the
 * running minute and calls younger than `SLOW_WORK_MS`.
 * @complexity O(1) per call; memory is one entry per open span and per key seen this minute.
 */
export function foldRepeatedSpans({ store }: { readonly store: SqliteTraceStore }): SpanWriter {
  const open = new Map<string, OpenSpan>();
  const minute = createMinute(store);

  function writeStart(entry: OpenSpan): void {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    store.recordSpan(entry.start);
  }

  function writeAll(): void {
    for (const entry of open.values()) if (entry.timer !== undefined) writeStart(entry);
    minute.close();
  }

  if (typeof store.close === 'function') holders.set(store.close, (holders.get(store.close) ?? new Set()).add(writeAll));

  return {
    recordSpan(start): void {
      if (!isFoldable(start) || open.size >= MAX_OPEN) return store.recordSpan(start);
      const entry: OpenSpan = { start };
      open.set(start.spanId, entry);
      // Only the start's name is known yet; the end decides whether this call is folded.
      if (minute.count(JSON.stringify(['start', start.kind, start.name])) <= SAVED_PER_MINUTE) return store.recordSpan(start);
      entry.timer = setTimeout(() => writeStart(entry), SLOW_WORK_MS);
      entry.timer.unref();
    },
    finishSpan(end): void {
      const entry = open.get(end.spanId);
      if (entry === undefined) return store.finishSpan(end);
      open.delete(end.spanId);
      const quick = isQuickSuccess(entry.start, end);
      const key = quick ? outcomeKey(entry.start, end) : undefined;
      const repeat = key === undefined ? 0 : minute.count(key);
      if (entry.timer !== undefined) {
        if (key !== undefined && repeat > SAVED_PER_MINUTE) {
          clearTimeout(entry.timer);
          return minute.fold(key, entry.start, end);
        }
        writeStart(entry);
      }
      store.finishSpan(end);
    },
    discardSpan(required): void {
      const entry = open.get(required.spanId);
      open.delete(required.spanId);
      // A start still in memory has no row to remove.
      if (entry?.timer !== undefined) clearTimeout(entry.timer);
      else store.discardSpan(required);
    },
  };
}
