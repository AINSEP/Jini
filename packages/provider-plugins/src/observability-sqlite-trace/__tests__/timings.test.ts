import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readFailureFacts } from '../failure-facts.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { readSlowestTraces, readTraceSpans, readTraceTimingExamples, readTraceTimings } from '../reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

it('reports nearest-rank percentiles that match a hand-worked list', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-timings-'));
  const path = join(directory, 'trace.sqlite');
  const store = createSqliteTraceStore({
    path, tags: { app: 'test', scenario: 'default', commit: 'unknown' }, open: () => openTestTraceDatabase(path).db,
  });
  try {
    const port = createSqliteTraceObservabilityPort({ store });
    // Twenty durations, 10..200 ms, written out of order.
    for (let step = 20; step >= 1; step--) {
      port.recordFinished!({ kind: 'http.request', name: 'GET /a/:id', startedAt: 1_000 + step, durationMs: step * 10,
        outcome: '200', failed: step === 1, attributes: { 'http.method': 'GET', 'http.route': '/a/:id' } });
    }
    await store.flush({});

    const now = () => 2_000;
    // Nearest rank over n=20: p50 is the 10th value, p90 the 18th, p95 the 19th, p99 the 20th.
    expect((await readTraceTimings({ path, now })).rows).toEqual([expect.objectContaining({
      kind: 'http.request', name: 'GET /a/:id', count: 20, failed: 1,
      p50Ms: 100, p90Ms: 180, p95Ms: 190, p99Ms: 200, maxMs: 200, totalMs: 2100, lastSeenAt: 1_020,
    })]);
    expect((await readSlowestTraces({ path, now }, { limit: 2 })).map(trace => trace.span.durationMs)).toEqual([200, 190]);
    expect(await readTraceTimingExamples({ path, now }, { kind: 'http.request', name: 'GET /a/:id', limit: 1 })).toEqual([
      expect.objectContaining({ at: 1_020, durationMs: 200, outcome: '200', failed: false,
        attributes: { 'http.method': 'GET', 'http.route': '/a/:id' } }),
    ]);

    // Without `since` only the last 24 hours count, and these rows are from 1970.
    expect((await readTraceTimings({ path })).rows).toEqual([]);
    expect((await readTraceTimings({ path }, { since: 0 })).rows).toEqual([expect.objectContaining({ count: 20 })]);
    expect(await readTraceTimings({ path, maxSamples: 5 }, { since: 0 }))
      .toEqual({ rows: [expect.objectContaining({ count: 5, p50Ms: 180, lastSeenAt: 1_020 })], truncated: true });

    port.recordFinished!({ kind: 'http.request', name: 'GET /one', startedAt: 1_100, durationMs: 5_000,
      outcome: '200', failed: false, attributes: { 'http.method': 'GET', 'http.route': '/one' } });
    await store.flush({});
    const filtered = await readTraceTimings({ path, now }, { minCount: 20, limit: 1 });
    expect(filtered.rows).toEqual([expect.objectContaining({ name: 'GET /a/:id', count: 20 })]);
    expect(filtered.truncated).toBe(false);
    expect(await readTraceTimings({ path, now, maxSamples: 5 }, { minCount: 20 }))
      .toEqual({ rows: [], truncated: true });

    const [slowest] = await readSlowestTraces({ path, now }, { limit: 1 });
    expect(await readTraceSpans({ path }, { traceId: slowest!.traceId! }))
      .toEqual({ spans: [slowest!.span], truncated: false });
  } finally {
    await store.close({});
    await rm(directory, { recursive: true, force: true });
  }
});

it('says why a name fails, when it last did and whether a later run succeeded', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-failures-'));
  const path = join(directory, 'trace.sqlite');
  const store = createSqliteTraceStore({
    path, tags: { app: 'test', scenario: 'default', commit: 'unknown' }, open: () => openTestTraceDatabase(path).db,
  });
  try {
    let spans = 0;
    const record = (name: string, startedAt: number, failed: boolean, errorMessage?: string) => {
      const spanId = `span-${++spans}`;
      store.recordSpan({ spanId, kind: 'job.step', name, startedAt, traceId: null, parentSpanId: null });
      store.finishSpan({ spanId, endedAt: startedAt + 1, outcome: failed ? 'error' : 'ok', failed, errorMessage });
    };
    record('broken', 1_001, true, 'no route');
    record('broken', 1_002, true, 'no route');
    record('broken', 1_003, true);
    record('recovered', 1_001, true);
    record('recovered', 1_002, false);
    record('fine', 1_001, false);
    await store.flush({});

    const { rows } = await readTraceTimings({ path }, { since: 0 });
    const failureOf = (name: string) => rows.find(row => row.name === name)!.failure;
    expect(failureOf('broken')).toEqual({
      lastFailedAt: 1_003, stillFailing: true, reasons: [{ text: 'no route', count: 2, lastAt: 1_002 }],
    });
    expect(failureOf('recovered')).toEqual({ lastFailedAt: 1_001, stillFailing: false, reasons: [] });
    expect(failureOf('fine')).toBeUndefined();

    // A slower successful group must not occupy the only active-failure row.
    store.recordSpan({ spanId: 'slow', traceId: null, parentSpanId: null, kind: 'job.step', name: 'slow', startedAt: 1_000 });
    store.finishSpan({ spanId: 'slow', endedAt: 2_000, outcome: 'ok', failed: false });
    await store.flush({});
    const active = await readTraceTimings({ path }, { since: 0, activeFailures: true, limit: 1 });
    expect(active.rows).toMatchObject([{ name: 'broken', failure: { stillFailing: true } }]);

    const limited = await readTraceTimings({ path, maxSamples: 2 }, { since: 0, nameContains: 'broken' });
    expect(limited.rows).toMatchObject([{ count: 2, failed: 2, sampled: true, failure: {
      reasons: [{ text: 'no route', count: 1 }],
    } }]);
  } finally {
    await store.close({});
    await rm(directory, { recursive: true, force: true });
  }
});

it('returns only leading failure reasons and the latest failure from SQLite', () => {
  const sqlite = process.getBuiltinModule('node:sqlite');
  const connection = new sqlite.DatabaseSync(':memory:');
  try {
    connection.exec(`CREATE TABLE errors (
      trace_id TEXT, app TEXT, scenario TEXT, "commit" TEXT, occurred_at INTEGER, operation TEXT, message TEXT, stack TEXT
    )`);
    let evidenceRows = 0;
    const facts = readFailureFacts({
      query: (sql, params = []) => {
        const rows = connection.prepare(sql).all(...params);
        if (sql.includes(' AS times')) evidenceRows = rows.length;
        return rows;
      },
      params: [], window: [0, 100], hasLaunches: false,
      seen: `numbers(at) AS (VALUES (1) UNION ALL SELECT at + 1 FROM numbers WHERE at < 20),
        seen AS (SELECT 'operation' AS kind, 'work' AS name, at, 1 AS failed, 'failed' AS outcome,
          'Reason ' || at AS reason, NULL AS trace_id, NULL AS launch_id, at AS settled_at,
          'test' AS app, 'test' AS scenario, 'one' AS "commit" FROM numbers)`,
    }).values().next().value;
    expect(facts).toMatchObject({ lastFailedAt: 20, stillFailing: true });
    expect(facts?.reasons).toHaveLength(3);
    expect(evidenceRows).toBeLessThanOrEqual(4);
  } finally { connection.close(); }
});

it('identifies missing files by base name', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-missing-'));
  try {
    await expect(readTraceTimings({ path: join(directory, 'trace.sqlite') })).rejects.toMatchObject({
      code: 'sqlite_trace_file_not_found', message: 'Trace file not found: trace.sqlite',
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('takes request failure evidence from the same release and read window', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-failure-evidence-'));
  const path = join(directory, 'trace.sqlite');
  using database = openTestTraceDatabase(path);
  const { db } = database;
  const tags = { app: 'test', scenario: 'default', commit: 'one' };
  const store = createSqliteTraceStore({ path, tags, open: () => db });
  try {
    store.recordSpan({ spanId: 'span', traceId: 'trace', parentSpanId: null,
      kind: 'http.request', name: 'route', startedAt: 1_000 });
    store.finishSpan({ spanId: 'span', endedAt: 1_050, outcome: '500', failed: true });
    store.recordError({ errorId: 'right', traceId: 'trace', operation: 'request', message: 'Write failed', occurredAt: 1_040 });
    store.recordError({ errorId: 'late', traceId: 'trace', operation: 'request', message: 'Too late', occurredAt: 3_000 });
    await store.flush({});
    await db.run({ sql: `INSERT INTO errors(app, scenario, "commit", error_id, trace_id, operation, message, occurred_at)
      VALUES (?, ?, 'two', 'other', 'trace', 'request', 'Other release', 1050)`, params: [tags.app, tags.scenario] });
    const { rows } = await readTraceTimings({ path }, { since: 0, until: 2_000 });
    expect(rows[0]?.failure?.reasons).toEqual([{ text: 'Write failed', count: 1, lastAt: 1_000 }]);
  } finally {
    await store.close({});
    await rm(directory, { recursive: true, force: true });
  }
});

it('recognizes legacy refusals in timing reports and individual spans', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-timings-'));
  const path = join(directory, 'trace.sqlite');
  const store = createSqliteTraceStore({
    path, tags: { app: 'test', scenario: 'default', commit: 'unknown' }, open: () => openTestTraceDatabase(path).db,
  });
  try {
    store.recordSpan({ spanId: 'legacy', traceId: 'trace', parentSpanId: null, kind: 'http.request', name: 'GET /', attributes: {
      'http.method': 'GET', 'http.route': '/',
    }, startedAt: 100 });
    store.finishSpan({ spanId: 'legacy', endedAt: 200, outcome: '403', failed: false });
    await store.flush({});
    const source = { path, now: () => 300 };
    const refusal = { failed: true, outcome: '403', result: 'refused', reasonCode: 'HTTP_403' };
    expect.soft((await readTraceTimings(source)).rows[0]).toMatchObject({ failed: 1 });
    expect.soft((await readTraceSpans(source, { traceId: 'trace' })).spans[0]).toMatchObject(refusal);
    expect.soft((await readTraceTimingExamples(source, { kind: 'http.request', name: 'GET /' }))[0]).toMatchObject(refusal);
  } finally {
    await store.close({});
    await rm(directory, { recursive: true, force: true });
  }
});

it('groups finished job attempts by name and shows their results without routing spans', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'job-timings-'));
  const path = join(directory, 'trace.sqlite');
  const store = createSqliteTraceStore({
    path, tags: { app: 'test', scenario: 'default', commit: 'unknown' }, open: () => openTestTraceDatabase(path).db,
  });
  try {
    const port = createSqliteTraceObservabilityPort({ store });
    port.recordFinished!({ kind: 'operation', name: 'routing', startedAt: 1, durationMs: 50, failed: false, outcome: 'ok' });
    const job = { kind: 'job_run', name: 'sync', queue: null, attempt: 1, maxAttempts: null, enqueuedAt: 1,
      startedAt: 10, endedAt: 30, at: 30, errorCode: null } as const;
    store.signals.record({ ...job, jobId: 'one', state: 'succeeded' });
    store.signals.record({ ...job, jobId: 'two', state: 'failed', errorCode: 'timeout', endedAt: 40, at: 40 });
    await store.flush({});
    const source = { path, now: () => 100 };
    expect.soft((await readTraceTimings(source, { kinds: ['job'] })).rows).toMatchObject([
      { kind: 'job', name: 'sync', count: 2, failed: 1, maxMs: 30, failure: { reasons: [{ text: 'timeout' }] } },
    ]);
    expect((await readTraceTimingExamples(source, { kind: 'job', name: 'sync' })).map(row => row.outcome))
      .toEqual(['failed', 'succeeded']);
  } finally {
    await store.close({});
    await rm(directory, { recursive: true, force: true });
  }
});
