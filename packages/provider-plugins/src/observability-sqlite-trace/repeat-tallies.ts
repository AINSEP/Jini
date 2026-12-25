/**
 * @file What one minute has seen, per scope. The scope `''` counts local roots across the process;
 * every other scope is one parent span and counts only the calls directly under it, so no trace is
 * ever given another's work. Folded calls of a scope end up in one span per outcome.
 */
import type { OperationAttributes, TraceIds } from '@jini-ai/core/contracts/observability';
import type { SpanEnd, SpanStart } from './contract.js';
import type { SqliteTraceStore } from './store.js';

export type SpanWriter = Pick<SqliteTraceStore, 'recordSpan' | 'finishSpan' | 'discardSpan'>;

const MINUTE_MS = 60_000;
/** Past these, work is written as it arrives, so names that never repeat cannot grow memory. */
const MAX_KEYS = 2_000;
const MAX_SCOPES = 2_000;
/** Folded rows one scope holds before it writes them. Kept well under the write queue's capacity, since
 * they are all written at once. */
const MAX_FOLDED = 500;
/** What timing reads group by. Attributes that belong to one call are not kept on a folded row. */
const GROUP_ATTRIBUTES = ['http.method', 'http.route', 'http.status_code', 'db.system', 'db.operation', 'db.table'] as const;

/** The calls folded under one key. `start` and `end` are the latest one's. */
interface Folded { start: SpanStart; end: SpanEnd; count: number; totalMs: number; maxMs: number }
interface Scope { readonly counts: Map<string, number>; readonly folded: Map<string, Folded> }
export type Tallies = ReturnType<typeof createTallies>;

function groupAttributes(end: SpanEnd): OperationAttributes {
  const attributes = end.attributes ?? {};
  return Object.fromEntries(GROUP_ATTRIBUTES.flatMap(key => attributes[key] === undefined ? [] : [[key, attributes[key]]]));
}

/** The name alone says when to hold a call back; only its end says what it was. */
export function startKey({ kind, name }: SpanStart): string {
  return JSON.stringify(['start', kind, name]);
}

/** The name is not enough for a query, which is told apart by its operation and table. */
export function outcomeKey(start: SpanStart, end: SpanEnd): string {
  return JSON.stringify(['end', start.kind, end.name ?? start.name, end.outcome, groupAttributes(end)]);
}

function combined(prior: Folded | undefined, next: Folded): Folded {
  if (prior === undefined) return next;
  return { ...next, count: prior.count + next.count, totalMs: prior.totalMs + next.totalMs, maxMs: Math.max(prior.maxMs, next.maxMs) };
}

/** The row for the calls folded in one scope. A process-wide row starts a trace of its own. */
function writeFolded(writer: SpanWriter, ids: TraceIds, scopeId: string, { start, end, count, totalMs, maxMs }: Folded): void {
  const attributes = groupAttributes(end);
  const name = end.name ?? start.name;
  const processWide = scopeId === '';
  writer.recordSpan({
    ...start, spanId: ids.spanId, traceId: processWide ? ids.traceId : start.traceId,
    parentSpanId: processWide ? null : scopeId, name, attributes,
  });
  writer.finishSpan({
    spanId: ids.spanId, name, outcome: end.outcome, failed: false, endedAt: start.startedAt + maxMs,
    attributes: { ...attributes, 'repeat.count': count, 'repeat.total_ms': totalMs, 'repeat.max_ms': maxMs },
  });
}

/** `isHeld` names the parents that have no row yet; their folded calls wait for them. */
export function createTallies({ writer, mintIds, isHeld }: {
  writer: SpanWriter; mintIds: () => TraceIds; isHeld: (spanId: string) => boolean;
}) {
  const scopes = new Map<string, Scope>();
  let timer: NodeJS.Timeout | undefined;

  /** Writes the folded calls a scope holds; its counts stay. */
  function writeRows(scopeId: string, { folded }: Scope): void {
    for (const group of folded.values()) writeFolded(writer, mintIds(), scopeId, group);
    folded.clear();
  }
  /** Writes a scope's folded calls and forgets its counts. */
  function write(scopeId: string): void {
    const scope = scopes.get(scopeId);
    if (scope === undefined) return;
    scopes.delete(scopeId);
    writeRows(scopeId, scope);
  }
  function endMinute(): void {
    clearTimeout(timer);
    timer = undefined;
    for (const scopeId of scopes.keys()) if (scopeId === '' || !isHeld(scopeId)) write(scopeId);
    if (scopes.size > 0) arm();
  }
  function arm(): void {
    if (timer !== undefined) return;
    timer = setTimeout(endMinute, MINUTE_MS);
    timer.unref();
  }
  function makeRoom(): void {
    for (const scopeId of scopes.keys()) if (scopeId !== '' && !isHeld(scopeId)) return write(scopeId);
  }
  function scopeOf(scopeId: string): Scope {
    let scope = scopes.get(scopeId);
    if (scope === undefined) {
      if (scopes.size >= MAX_SCOPES) makeRoom();
      scope = { counts: new Map(), folded: new Map() };
      scopes.set(scopeId, scope);
    }
    arm();
    return scope;
  }
  function fold(scopeId: string, key: string, group: Folded): void {
    const scope = scopeOf(scopeId);
    const full = scope.folded.size >= MAX_FOLDED && !scope.folded.has(key);
    // A parent with no row yet keeps its calls: it is written or folded within `SLOW_WORK_MS`.
    if (full && (scopeId === '' || !isHeld(scopeId))) writeRows(scopeId, scope);
    scope.folded.set(key, combined(scope.folded.get(key), group));
  }

  return {
    write,
    endMinute,
    /** How many times this key came up in the scope this minute, or 0 when there are too many keys. */
    count(scopeId: string, key: string): number {
      const { counts } = scopeOf(scopeId);
      const next = (counts.get(key) ?? 0) + 1;
      if (next === 1 && counts.size >= MAX_KEYS) return 0;
      counts.set(key, next);
      return next;
    },
    add(scopeId: string, start: SpanStart, end: SpanEnd): void {
      const duration = end.endedAt - start.startedAt;
      fold(scopeId, outcomeKey(start, end), { start, end, count: 1, totalMs: duration, maxMs: duration });
    },
    /** A parent that gets no row hands what was folded under it to its own scope. */
    merge(from: string, into: string): void {
      const scope = scopes.get(from);
      if (scope === undefined) return;
      scopes.delete(from);
      for (const [key, group] of scope.folded) fold(into, key, group);
    },
  };
}
