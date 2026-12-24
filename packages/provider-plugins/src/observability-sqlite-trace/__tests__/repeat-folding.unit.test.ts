import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { readTraceTimings } from '../reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };

// Only the timers are faked, so the write queue still runs on its own.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

async function trace() {
  const directory = await mkdtemp(join(tmpdir(), 'trace-repeats-'));
  const path = join(directory, 'trace.sqlite');
  const store = createSqliteTraceStore({ path, tags, open: () => openTestTraceDatabase(path).db });
  let time = 1_000;
  const port = createSqliteTraceObservabilityPort({ store }, { now: () => time });
  const begin = () => port.trackRequest({ method: 'GET', path: 'unmatched' });
  const request = ({ took = 1, statusCode = 200, routePattern = '/poll', quietWhenFast = false } = {}) => {
    const tracker = begin();
    time += took;
    tracker.end({ statusCode, routePattern, ...(quietWhenFast ? { quietWhenFast } : {}) });
  };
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
    path, store, port, request, begin, rows,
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
