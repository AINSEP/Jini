import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { readTraceTimings } from '../reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };
type Span = { id: string; trace: string; parent: string | null; name: string; outcome: string | null; took: number | null; calls: number };

/** The rows directly under a span, and the calls they stand for. */
function under(spans: readonly Span[], parent: Span | undefined) {
  const children = spans.filter(span => span.parent === parent?.id);
  expect(children.every(child => child.trace === parent?.trace)).toBe(true);
  return { rows: children.length, calls: children.reduce((sum, child) => sum + child.calls, 0) };
}

// Only the timers are faked, so the write queue still runs on its own.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

async function trace() {
  const directory = await mkdtemp(join(tmpdir(), 'trace-repeats-'));
  const path = join(directory, 'trace.sqlite');
  const open = () => openTestTraceDatabase(path).db;
  const store = createSqliteTraceStore({ path, tags, open });
  let time = 1_000;
  const port = createSqliteTraceObservabilityPort({ store }, { now: () => time });
  const begin = () => port.trackRequest({ method: 'GET', path: 'unmatched' });
  const request = ({ took = 1, statusCode = 200, routePattern = '/poll', quietWhenFast = false, work = () => {} } = {}) => {
    const tracker = begin();
    tracker.run!(work);
    time += took;
    tracker.end({ statusCode, routePattern, ...(quietWhenFast ? { quietWhenFast } : {}) });
  };
  const query = (table = 'settings') => {
    const tracked = port.trackDbQuery({ system: 'sqlite' });
    time += 1;
    tracked.end({ operation: 'select', table });
  };
  const queries = (count: number, table?: string) => () => { for (let i = 0; i < count; i++) query(table); };
  const select = async <Row>(sql: string): Promise<Row[]> => {
    await store.flush({});
    const reader = openTestTraceDatabase(path);
    const found = await reader.db.query({ sql });
    reader.db.close({});
    return found as Row[];
  };
  /** Every span with the number of calls it stands for. */
  const spans = () => select<Span>(`SELECT span_id AS id, trace_id AS trace, parent_span_id AS parent, name, outcome,
    ended_at - started_at AS took, coalesce(json_extract(attributes, '$."repeat.count"'), 1) AS calls FROM spans`);
  const rows = async () => {
    await store.flush({});
    const reader = openTestTraceDatabase(path);
    const found = await reader.db.query({ sql: `SELECT name, outcome, ended_at - started_at AS took,
      json_extract(attributes, '$."repeat.count"') AS count, json_extract(attributes, '$."repeat.total_ms"') AS total,
      json_extract(attributes, '$."repeat.max_ms"') AS max FROM spans ORDER BY started_at` });
    reader.db.close({});
    return found as { name: string; outcome: string | null; took: number | null; count: number | null; total: number | null; max: number | null }[];
  };
  return {
    path, open, store, port, request, begin, rows, query, queries, select, spans,
    now: () => time,
    pass: (milliseconds: number) => { time += milliseconds; },
    async dispose() {
      await store.close({});
      await rm(directory, { recursive: true, force: true });
    },
  };
}

it('keeps 10 rows of 660 identical quick successes and adds up the rest in one', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 660; i++) t.request({ took: i % 5 + 1 });
    expect(await t.rows()).toHaveLength(10);
    vi.advanceTimersByTime(60_000);
    const rows = await t.rows();
    expect(rows).toHaveLength(11);
    // 132 rounds of 1..5 ms is 1980 ms, of which the first 10 calls took 30.
    expect(rows.filter(row => row.count !== null)).toEqual([
      { name: 'GET /poll', outcome: '200', took: 5, count: 650, total: 1_950, max: 5 },
    ]);

    // The next minute starts again with single rows.
    t.request();
    expect(await t.rows()).toHaveLength(12);
  } finally {
    await t.dispose();
  }
});

it('saves a failure, a slow call and another route in the middle of a flood', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 40; i++) t.request();
    t.request({ statusCode: 500 });
    t.request({ took: 51 });
    t.request({ routePattern: '/rare' });
    for (let i = 0; i < 40; i++) t.request();
    const single = await t.rows();
    expect(single.filter(row => row.outcome === '500')).toHaveLength(1);
    expect(single.filter(row => row.took === 51)).toHaveLength(1);
    expect(single.filter(row => row.name === 'GET /rare')).toHaveLength(1);
    expect(single).toHaveLength(13);
  } finally {
    await t.dispose();
  }
});

it('saves the start of a call that hangs while its name is flooding', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 20; i++) t.request();
    t.begin();
    expect(await t.rows()).toHaveLength(10);
    vi.advanceTimersByTime(50);
    const rows = await t.rows();
    expect(rows).toHaveLength(11);
    expect(rows.filter(row => row.took === null)).toEqual([expect.objectContaining({ name: 'GET', outcome: null })]);
  } finally {
    await t.dispose();
  }
});

it('writes open starts and pending counts when the store closes', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 25; i++) t.request();
    t.begin();
    await t.store.close({});
    const reader = openTestTraceDatabase(t.path);
    const [found] = await reader.db.query({ sql: `SELECT count(*) AS rows, sum(ended_at IS NULL) AS open,
      sum(json_extract(attributes, '$."repeat.count"')) AS folded FROM spans` });
    reader.db.close({});
    expect(found).toEqual({ rows: 12, open: 1, folded: 15 });
  } finally {
    await t.dispose();
  }
});

it('removes nothing and writes nothing for a quiet request whose start was held', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 30; i++) t.request({ quietWhenFast: true });
    vi.advanceTimersByTime(60_000);
    expect(await t.rows()).toEqual([]);
  } finally {
    await t.dispose();
  }
});

it('reports the same counts and totals as the calls it folded', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 100; i++) t.request({ took: i < 50 ? 2 : 4 });
    t.request({ took: 200, statusCode: 500 });
    vi.advanceTimersByTime(60_000);
    await t.store.flush({});
    const { rows } = await readTraceTimings({ path: t.path, now: t.now }, { minCount: 101 });
    // 50 x 2 ms + 50 x 4 ms + 200 ms. The 90 folded calls rank at their mean of 3 ms, where single
    // rows would have given 4 ms. The slow call is a single row, so it does not move the percentiles.
    expect(rows).toEqual([expect.objectContaining({
      name: 'GET /poll', count: 101, failed: 1, totalMs: 500, maxMs: 200, p50Ms: 3, p90Ms: 3, p99Ms: 3,
    })]);
  } finally {
    await t.dispose();
  }
});

it('never folds AI runs or tool calls', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 15; i++) {
      t.port.trackAgentRun({ runId: `run-${i}` }).end({ status: 'succeeded' });
      t.port.trackOperation({ name: 'tool.call' }).end({ outcome: 'ok', failed: false });
      t.port.trackOperation({ name: 'save' }).end({ outcome: 'ok', failed: false });
    }
    const names = (await t.rows()).map(row => row.name);
    expect(names.filter(name => name === 'invoke_agent')).toHaveLength(15);
    expect(names.filter(name => name === 'tool.call')).toHaveLength(15);
    expect(names.filter(name => name === 'save')).toHaveLength(10);
  } finally {
    await t.dispose();
  }
});

it.each([
  { kind: 'slow', took: 200, statusCode: 200, outcome: '200' },
  { kind: 'failed', took: 1, statusCode: 500, outcome: '500' },
])('keeps every child of a $kind request during a flood', async ({ took, statusCode, outcome }) => {
  const t = await trace();
  try {
    for (let i = 0; i < 100; i++) t.request({ work: t.queries(3) });
    t.request({ took, statusCode, routePattern: '/poll', work: t.queries(12) });
    const spans = await t.spans();
    const kept = spans.filter(span => span.outcome === outcome && span.parent === null && span.took === took + 12 && span.calls === 1);
    expect(kept).toHaveLength(1);
    // 10 queries of their own and one row for the other 2, all under this request.
    expect(under(spans, kept[0])).toEqual({ rows: 11, calls: 12 });
  } finally {
    await t.dispose();
  }
});

it('never gives one request the queries of another with the same name', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 20; i++) t.request();
    const [first, second, third] = [t.begin(), t.begin(), t.begin()];
    for (let i = 0; i < 8; i++) for (const tracker of [first, second, third]) tracker.run!(() => t.query());
    first.end({ statusCode: 500, routePattern: '/first' });
    second.end({ statusCode: 500, routePattern: '/second' });
    third.end({ statusCode: 200, routePattern: '/poll' });
    const spans = await t.spans();
    for (const name of ['GET /first', 'GET /second']) {
      expect(under(spans, spans.find(span => span.name === name))).toEqual({ rows: 8, calls: 8 });
    }
    expect(spans.filter(span => span.name === 'db')).toHaveLength(16);
  } finally {
    await t.dispose();
  }
});

it('saves the whole trace of a quick request that records an error or a tool call', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 20; i++) t.request();
    t.request({ routePattern: '/poll', work: () => {
      t.query();
      t.port.trackOperation({ name: 'load' }).run(() => {
        t.query();
        t.port.reportError({ error: new Error('boom'), context: { operation: 'load' } });
      });
      t.query();
    } });
    t.request({ routePattern: '/poll', work: () => {
      t.query();
      t.port.trackOperation({ name: 'tool.call' }).end({ outcome: 'ok', failed: false });
    } });
    vi.advanceTimersByTime(60_000);
    const spans = await t.spans();
    const [failing] = await t.select<{ id: string }>('SELECT span_id AS id FROM errors');
    const load = spans.find(span => span.id === failing?.id);
    expect(load?.name).toBe('load');
    const request = spans.find(span => span.id === load?.parent);
    expect(under(spans, request)).toEqual({ rows: 3, calls: 3 });
    expect(under(spans, load)).toEqual({ rows: 1, calls: 1 });
    const tool = spans.find(span => span.name === 'tool.call');
    expect(under(spans, spans.find(span => span.id === tool?.parent))).toEqual({ rows: 2, calls: 2 });
  } finally {
    await t.dispose();
  }
});

it('keeps the parent of an AI run recorded through a second store of the same file', async () => {
  const t = await trace();
  const ai = createSqliteTraceStore({ path: t.path, tags, open: t.open });
  try {
    for (let i = 0; i < 20; i++) t.request();
    let parent: { traceId: string; spanId: string } | undefined;
    t.request({ work: () => {
      parent = t.port.activeTraceIds?.({});
      ai.recordAiTrace({ event: { kind: 'run_started', traceId: 'a'.repeat(32), runId: 'run', at: t.now(), agentId: 'agent',
        provider: null, model: null, sessionId: null, input: null, tags: [], parentTrace: parent! } });
    } });
    await ai.flush({});
    expect((await t.spans()).filter(span => span.id === parent?.spanId)).toHaveLength(1);
  } finally {
    await ai.close({});
    await t.dispose();
  }
});

it('shows 10 rows and a count for 500 identical queries in one request', async () => {
  const t = await trace();
  try {
    t.request({ routePattern: '/saved', work: t.queries(500) });
    for (let i = 0; i < 20; i++) t.request();
    t.request({ routePattern: '/held', statusCode: 500, work: t.queries(500) });
    const spans = await t.spans();
    for (const name of ['GET /saved', 'GET /held']) {
      const request = spans.find(span => span.name === name);
      expect(under(spans, request)).toEqual({ rows: 11, calls: 500 });
      expect(spans.filter(span => span.parent === request?.id && span.calls === 490)).toHaveLength(1);
    }
  } finally {
    await t.dispose();
  }
});

it('folds under a long parent once a minute', async () => {
  const t = await trace();
  try {
    const job = t.port.trackOperation({ name: 'job' });
    for (let minute = 0; minute < 3; minute++) {
      job.run(t.queries(100));
      vi.advanceTimersByTime(60_000);
      const spans = await t.spans();
      expect(under(spans, spans.find(span => span.name === 'job'))).toEqual({ rows: 11 * (minute + 1), calls: 100 * (minute + 1) });
    }
    job.end({ outcome: 'ok', failed: false });
    expect(await t.spans()).toHaveLength(34);
  } finally {
    await t.dispose();
  }
});

it('counts the queries of folded requests into rows of their own trace', async () => {
  const t = await trace();
  try {
    for (let i = 0; i < 30; i++) t.request({ work: t.queries(2) });
    vi.advanceTimersByTime(60_000);
    const spans = await t.spans();
    const folded = spans.filter(span => span.calls > 1);
    expect(folded.map(span => [span.name, span.calls, span.parent]).sort()).toEqual([['GET /poll', 20, null], ['db', 40, null]]);
    const others = new Set(spans.filter(span => span.calls === 1).map(span => span.trace));
    expect(folded.filter(span => others.has(span.trace))).toEqual([]);
    expect(new Set(folded.map(span => span.trace)).size).toBe(2);
    const { rows } = await readTraceTimings({ path: t.path, now: t.now }, { minCount: 1 });
    expect(rows.map(row => [row.name, row.count]).sort()).toEqual([['GET /poll', 30], ['select settings', 60]]);
  } finally {
    await t.dispose();
  }
});

it('keeps folding after spans that never end', async () => {
  const t = await trace();
  try {
    // More than the held calls have room for, so the oldest are written to make room.
    for (let i = 0; i < 10_020; i++) t.port.trackOperation({ name: 'hang' });
    expect((await t.spans()).filter(span => span.name === 'hang')).toHaveLength(20);
    for (let i = 0; i < 30; i++) t.request();
    // 10 rows of 30: the rest are still being counted, so folding did not switch off.
    expect((await t.spans()).filter(span => span.name === 'GET /poll')).toHaveLength(10);
  } finally {
    await t.dispose();
  }
});

it('forgets the ports of a store that closed', async () => {
  const t = await trace();
  try {
    const gone: { traceId: string; spanId: string }[] = [];
    for (let round = 0; round < 3; round++) {
      const store = createSqliteTraceStore({ path: t.path, tags, open: t.open });
      const port = createSqliteTraceObservabilityPort({ store });
      let last: { traceId: string; spanId: string } | undefined;
      // Past the first 10, so the last one is folded and gets no row.
      for (let i = 0; i < 12; i++) {
        const tracker = port.trackRequest({ method: 'GET', path: 'unmatched' });
        tracker.run!(() => { last = port.activeTraceIds?.({}); });
        tracker.end({ statusCode: 200, routePattern: '/closed' });
      }
      gone.push(last!);
      await store.close({});

      // Work that arrives after the close is neither held nor counted, so it starts no timer.
      const timers = vi.getTimerCount();
      for (let i = 0; i < 20; i++) port.trackOperation({ name: 'late' }).end({ outcome: 'ok', failed: false });
      expect(vi.getTimerCount()).toBe(timers);
    }

    // A closed port is not asked any more, so the live store saves these ids as given.
    gone.forEach((ids, index) => t.store.recordError({ errorId: `after-${index}`, operation: 'save', message: 'failed', occurredAt: t.now(), ...ids }));
    const errors = await t.select<{ id: string; span: string | null }>('SELECT error_id AS id, span_id AS span FROM errors ORDER BY error_id');
    expect(errors.map(error => error.span)).toEqual(gone.map(ids => ids.spanId));
  } finally {
    await t.dispose();
  }
});

it('writes folded rows out when there are too many kinds, and the totals still add up', async () => {
  const t = await trace();
  try {
    let next = 0;
    // 10 requests are saved; the other 700 are folded, each with a query on a table of its own.
    for (let i = 0; i < 710; i++) t.request({ work: () => t.query(`t${next++}`) });
    const queries = () => t.select<{ rows: number; calls: number }>(`SELECT count(*) AS rows,
      sum(coalesce(json_extract(attributes, '$."repeat.count"'), 1)) AS calls FROM spans WHERE name = 'db'`);
    // Some were written before the minute ended, to make room.
    expect((await queries())[0]!.rows).toBeGreaterThan(10);
    vi.advanceTimersByTime(60_000);
    expect(await queries()).toEqual([{ rows: 710, calls: 710 }]);
    const calls = (await t.spans()).filter(span => span.name === 'GET /poll').reduce((sum, span) => sum + span.calls, 0);
    expect(calls).toBe(710);
  } finally {
    await t.dispose();
  }
});

it('omits only quick successful idle passes', async () => {
  const t = await trace();
  try {
    for (const [name, took, failed] of [['empty', 1, false], ['slow', 100, false], ['failed', 1, true]] as const) {
      const pass = t.port.trackOperation({ name });
      t.pass(took);
      pass.end({ outcome: 'idle', failed });
    }
    expect((await t.rows()).map(row => row.name)).toEqual(['slow', 'failed']);
  } finally { await t.dispose(); }
});
