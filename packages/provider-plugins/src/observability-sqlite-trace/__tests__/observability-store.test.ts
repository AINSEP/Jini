import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ObservabilitySignal } from '@jini-ai/core/contracts/observability-module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAiTraceRecorder } from '@jini-ai/core/contracts/ai-trace';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { openAppTrace } from '../default.js';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase, V1_SCHEMA } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };
const NOW = 100_000_000;
const SIGNAL_TABLES = [
  'error_facts', 'freezes', 'job_runs', 'page_paints', 'process_samples', 'run_retries', 'run_timings', 'runaway_warnings',
  'startup_steps',
];

const job = {
  kind: 'job_run', at: 1_000, jobId: 'j1', name: 'import', queue: null, state: 'running', attempt: 1,
  maxAttempts: null, enqueuedAt: 500, startedAt: 1_000, endedAt: null, errorCode: null,
} as const;

/** One of every kind that has a table of its own. */
const signals: readonly ObservabilitySignal[] = [
  job,
  { kind: 'freeze', at: 1_000, role: 'daemon', operation: null, durationMs: 700 },
  { kind: 'startup_step', step: 'server', name: 'api', role: 'daemon', startedAt: 1_000, durationMs: 5, outcome: 'ready', errorCode: null },
  { kind: 'page_paint', at: 1_000, page: '/runs', firstContentMs: 10, largestContentMs: null },
  { kind: 'resource_sample', at: 1_000, role: 'daemon', pid: 1, rss: 100, heapUsed: 50, external: null, arrayBuffers: null, cpuCores: null },
  { kind: 'ai_run_timing', traceId: 't1', runId: 'r1', waitedMs: 20, firstReplyMs: null },
  { kind: 'ai_run_retry', traceId: 't1', runId: 'r1', at: 1_000, attempt: 1, errorCode: null, delayMs: null },
  { kind: 'runaway_warning', at: 1_000, role: 'daemon', state: 'shown', cause: 'cpu', callKind: null, name: null, since: 500, value: 2,
    limit: 1, memoryValue: null },
];

let folder: string;
let path: string;
let failures: unknown[];
let closers: (() => Promise<void>)[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'trace-observability-'));
  path = join(folder, 'trace.sqlite');
  failures = [];
  closers = [];
});

afterEach(async () => {
  for (const close of closers) await close();
  rmSync(folder, { recursive: true, force: true });
});

function open(capture?: 'full', trackLaunch = false) {
  const store = createSqliteTraceStore(
    { open: ({ path: file }) => openTestTraceDatabase(file).db, path, tags, errorText: 'redacted', ...(capture === undefined ? {} : { capture }) },
    {
      onFailure: failure => { failures.push(failure); },
      ...(trackLaunch ? { launch: { readComputerModel: async () => undefined } } : {}),
    },
  );
  closers.push(() => store.close({}));
  const reader = createTraceObservabilityReader({ path, beforeRead: () => store.flush({}), now: () => NOW });
  return { store, reader };
}

async function tableNames(): Promise<string[]> {
  using trace = openTestTraceDatabase(path);
  const rows = await trace.db.query({ sql: "SELECT name FROM sqlite_master WHERE type = 'table'" });
  return rows.map(row => String(row.name));
}

describe('observability records', () => {
  it('writes no signal table when no signal arrives', async () => {
    const { store, reader } = open();
    store.recordError({ errorId: 'e1', operation: 'save', message: 'failed', occurredAt: 1_000 });
    expect(await reader.readJobs({ since: 0 })).toEqual({ rows: [], truncated: false });
    expect(await reader.readJobTotals({ since: 0 })).toMatchObject({ queued: 0, running: 0, stuck: null });
    // A saved error writes its own facts and nothing else.
    expect((await tableNames()).filter(name => SIGNAL_TABLES.includes(name))).toEqual(['error_facts']);
    expect(failures).toEqual([]);
  });

  it('counts local product events by label, limits the time range, and clears the stored counts', async () => {
    const { store, reader } = open();
    store.productAnalytics.identify({ userId: 'private-user', traits: { role: 'viewer' } });
    await store.productAnalytics.capture({ name: 'panel_opened', userId: 'private-user', properties: { search: 'private query' } });
    await store.productAnalytics.capture({ name: 'panel_opened', userId: 'another-user' });
    await store.productAnalytics.capture({ name: 'document.opened', userId: 'another-user' });
    await store.productAnalytics.capture({ name: 'User entered text', userId: 'another-user' });
    const end = Date.now();

    expect((await reader.readProductUsage({ since: 0, until: end })).rows).toMatchObject([
      { name: 'panel_opened', count: 2, sampled: false },
      { name: 'document.opened', count: 1, sampled: false },
    ]);
    expect((await reader.readProductUsage({ since: end + 1, until: end + 2 })).rows).toEqual([]);
    using trace = openTestTraceDatabase(path);
    const columns = await trace.db.query({ sql: 'PRAGMA table_info(product_events)' });
    expect(columns.map(column => column.name)).toEqual(['app', 'scenario', 'commit', 'launch_id', 'at', 'name']);
    await store.clear({});
    expect((await reader.readProductUsage({ since: 0, until: end })).rows).toEqual([]);
  });

  it('adds up page speed per page, counting only the views that reported a measure', async () => {
    const { store, reader } = open();
    const paint = (at: number, page: string, largestContentMs: number | null) =>
      ({ kind: 'page_paint', at, page, firstContentMs: 10, largestContentMs }) as const;
    for (const signal of [paint(1_000, '/a', 100), paint(2_000, '/a', null), paint(3_000, '/a', 300), paint(1_500, '/b', 50)]) {
      store.signals.record(signal);
    }

    expect(await reader.readPagePaintTotals({ since: 0 })).toMatchObject({ truncated: false, rows: [
      { page: '/a', views: 3, lastSeenAt: 3_000, largestContentMs: { samples: 2, p50: 100, p95: 300 }, firstByteMs: { samples: 0, p50: null } },
      { page: '/b', views: 1 },
    ] });
  });

  it('upgrades existing samples and shows recent machine load beside the page view', async () => {
    using legacy = openTestTraceDatabase(path);
    await legacy.db.exec({ sql: V1_SCHEMA });
    await legacy.db.exec({ sql: `CREATE TABLE process_samples (
      app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, launch_id TEXT,
      at INTEGER NOT NULL, role TEXT NOT NULL, pid INTEGER, rss INTEGER, heap_used INTEGER,
      external INTEGER, array_buffers INTEGER, cpu_cores REAL
    ) STRICT` });
    await legacy.db.exec({ sql: `INSERT INTO process_samples (app, scenario, "commit", at, role, pid)
      VALUES ('test', 'unit', 'abc', 500, 'daemon', 1)` });
    const { store, reader } = open(undefined, true);
    const sample = { kind: 'resource_sample', at: 1_000, role: 'daemon', pid: 1, rss: 100,
      heapUsed: 50, external: null, arrayBuffers: null, cpuCores: null, machineLoad1: 2.75 } as const;
    store.signals.record(sample);
    store.recordResourceSample({ ts: 4_000, role: 'daemon', pid: 1, rss: 100, machineLoad1: 3.25 });
    const paint = { kind: 'page_paint', firstContentMs: 500, largestContentMs: 3_000 } as const;
    store.signals.record({ ...paint, page: '/before', at: 999 });
    store.signals.record({ ...paint, page: '/during', at: 5_000 });
    store.signals.record({ ...paint, page: '/after', at: 64_001 });

    expect((await reader.readResourceSamples({ since: 0 })).rows.map(({ pid, machineLoad1 }) => [pid, machineLoad1]))
      .toEqual([[1, 3.25], [1, 2.75], [1, undefined]]);
    expect((await reader.readPagePaints({ since: 0 })).rows.map(({ page, machineLoad1 }) => [page, machineLoad1]))
      .toEqual([['/after', undefined], ['/during', 3.25], ['/before', undefined]]);
    expect(failures).toEqual([]);
  });

  it('keeps version-one page spans and identifies the unavailable view history', async () => {
    using legacy = openTestTraceDatabase(path);
    await legacy.db.exec({ sql: V1_SCHEMA });
    await legacy.db.exec({ sql: `INSERT INTO spans (app, scenario, "commit", span_id, kind, name, started_at, ended_at, outcome)
      VALUES ('test', 'unit', 'abc', 'page-1', 'page', 'page.load', 500, 525, 'ok')` });
    const { reader } = open(undefined, true);
    expect((await reader.readTimings({ since: 0, kinds: ['page'] })).rows).toMatchObject([
      { name: 'page.load', count: 1, p95Ms: 25 },
    ]);
    expect(await reader.readPagePaintTotals({ since: 0 })).toEqual({ rows: [], truncated: false, pageTimingHistoryOnly: true });
    expect(await reader.readPagePaints({ since: 501 })).toEqual({ rows: [], truncated: false });
    expect(failures).toEqual([]);
  });

  it('shows recent machine load for a trace whose host does not record launches', async () => {
    const { store, reader } = open();
    store.recordResourceSample({ ts: 1_000, role: 'daemon', pid: 1, rss: 100, machineLoad1: 1.25 });
    store.signals.record({ kind: 'page_paint', at: 2_000, page: '/reports', firstContentMs: 20, largestContentMs: null });
    expect((await reader.readPagePaints({ since: 0 })).rows).toMatchObject([{ page: '/reports', machineLoad1: 1.25 }]);
  });

  it('keeps processor usage reported by the run sampler', async () => {
    const { store, reader } = open();
    store.recordResourceSample({ ts: 1_000, role: 'daemon', pid: 1, rss: 100, cpuCores: 0.5 });
    expect((await reader.readResourceSamples({ since: 0 })).rows).toMatchObject([{ pid: 1, cpuCores: 0.5 }]);
    expect((await reader.readResourceSeries({ since: 0, bucketMs: 1_000 })).rows).toMatchObject([{ cpuSamples: 1, cpuCoresAverage: 0.5 }]);
  });

  it('reads back each signal and clears every table', async () => {
    const { store, reader } = open();
    for (const signal of signals) store.signals.record(signal);

    expect((await reader.readJobs({ since: 0 })).rows).toMatchObject([{ jobId: 'j1', waitedMs: 500, stuck: true }]);
    expect((await reader.readFreezes({ since: 0 })).rows).toMatchObject([{ durationMs: 700 }]);
    expect((await reader.readStartupSteps({ since: 0 })).rows).toMatchObject([{ name: 'api', outcome: 'ready' }]);
    expect((await reader.readPagePaints({ since: 0 })).rows).toMatchObject([{ page: '/runs', largestContentMs: null }]);
    expect((await reader.readResourceSamples({ since: 0 })).rows).toMatchObject([{ rss: 100, cpuCores: null }]);
    expect((await reader.readResourceSeries({ since: 0, bucketMs: 1_000 })).rows).toMatchObject([{ samples: 1, cpuSamples: 0, rssMax: 100 }]);

    await store.clear({});
    expect((await reader.readJobs({ since: 0 })).rows).toEqual([]);
    using trace = openTestTraceDatabase(path);
    for (const name of SIGNAL_TABLES.filter(name => name !== 'error_facts')) {
      expect(await trace.db.query({ sql: `SELECT count(*) AS rows FROM ${name}` })).toMatchObject([{ rows: 0 }]);
    }
    expect(failures).toEqual([]);
  });

  it('reads the events of one warning as one row', async () => {
    const { store, reader } = open();
    const about = { kind: 'runaway_warning', role: 'daemon', cause: 'repeat', callKind: 'request', name: 'GET /a/:id', memoryValue: null } as const;
    store.signals.record({ ...about, at: 1_000, state: 'shown', since: 500, value: 12, limit: 5 });
    store.signals.record({ ...about, at: 2_000, state: 'interrupted', since: 500, value: 14, limit: 5 });
    store.signals.record({ ...about, at: 3_000, state: 'ended', since: null, value: null, limit: null });

    // The range holds only the end; when it began still comes back.
    expect((await reader.readWarnings({ since: 2_500 })).rows).toEqual([{
      role: 'daemon', cause: 'repeat', callKind: 'request', name: 'GET /a/:id', at: 3_000, state: 'ended', interrupted: true,
      since: 500, value: 14, limit: 5, memoryValue: null,
    }]);
    expect((await reader.readWarnings({ since: 3_500 })).rows).toEqual([]);
  });

  it('lists a warning still going on in a range that starts after anything was saved about it', async () => {
    const { store, reader } = open();
    const hour = 3_600_000;
    const about = { kind: 'runaway_warning', role: 'daemon', callKind: null, name: null, memoryValue: null, since: 500 } as const;
    store.signals.record({ ...about, cause: 'cpu', at: hour, state: 'shown', value: 2, limit: 1 });
    store.signals.record({ ...about, cause: 'freezes', at: hour, state: 'ended', value: null, limit: null });

    // Two hours on, the last hour is asked for.
    expect((await reader.readWarnings({ since: 2 * hour })).rows).toMatchObject([{ cause: 'cpu', state: 'ongoing' }]);
    // A range that ends before it began does not hold it.
    expect((await reader.readWarnings({ since: 0, until: hour - 1 })).rows).toEqual([]);
  });

  it('reads back that a memory warning is about the JavaScript memory', async () => {
    const { store, reader } = open();
    store.signals.record({ kind: 'runaway_warning', at: 1_000, role: 'daemon', state: 'shown', cause: 'memory', callKind: null, name: null,
      since: 500, value: 450_000_000, limit: 300_000_000, memoryValue: 'heap_added' });

    expect((await reader.readWarnings({ since: 0 })).rows).toMatchObject([{ cause: 'memory', memoryValue: 'heap_added' }]);
  });

  it('keeps the warnings of two processes apart', async () => {
    const { store, reader } = open();
    const about = { kind: 'runaway_warning', cause: 'cpu', callKind: null, name: null, memoryValue: null } as const;
    store.signals.record({ ...about, role: 'site-server', at: 1_000, state: 'shown', since: 500, value: 2, limit: 1 });
    store.signals.record({ ...about, role: 'daemon', at: 2_000, state: 'ended', since: null, value: null, limit: null });

    expect((await reader.readWarnings({ since: 0 })).rows).toMatchObject([
      { role: 'daemon', state: 'ended' }, { role: 'site-server', state: 'ongoing' },
    ]);
  });

  it('adds the warnings table to a file written without it', async () => {
    // Version 0.7.51 wrote the same schema version and every table but this one.
    const older = open();
    older.store.signals.record(job);
    expect((await older.reader.readWarnings({ since: 0 })).rows).toEqual([]);
    await older.store.close({});
    expect(await tableNames()).not.toContain('runaway_warnings');

    const { store, reader } = open();
    store.signals.record({ kind: 'runaway_warning', at: 1_000, role: 'daemon', state: 'shown', cause: 'cpu', callKind: null, name: null,
      since: 500, value: 2, limit: 1, memoryValue: null });

    expect((await reader.readWarnings({ since: 0 })).rows).toMatchObject([{ cause: 'cpu', state: 'ongoing' }]);
    expect((await reader.readJobs({ since: 0 })).rows).toMatchObject([{ jobId: 'j1' }]);
    expect(failures).toEqual([]);
  });

  it('counts a reading stored for several runs at once as one', async () => {
    const { store, reader } = open();
    const reading = { ts: 1_000, role: 'daemon', pid: 1, rss: 100 } as const;
    store.recordResourceSample({ ...reading, traceId: 't1' });
    store.recordResourceSample({ ...reading, traceId: 't2' });
    store.recordResourceSample({ ...reading, ts: 1_001, rss: 400, traceId: 't1' });

    expect((await reader.readResourceSamples({ since: 0 })).rows).toMatchObject([{ rss: 400 }, { rss: 100 }]);
    expect((await reader.readResourceSeries({ since: 0, bucketMs: 1_000 })).rows).toMatchObject([{ samples: 2, rssAverage: 250 }]);
  });

  it('measures the growth of each process from its lowest readings, never across two', async () => {
    const { store, reader } = open();
    // Pid 1 swings but holds on to 300 more by the end; pid 2 only swings.
    const heap = { 1: [100, 900, 500, 800, 400, 950, 420], 2: [600, 100, 500, 800, 700, 100, 600] };
    for (const pid of [1, 2] as const) {
      heap[pid].forEach((heapUsed, index) => store.signals.record({
        kind: 'resource_sample', at: 1_000 + index * 100 + pid, role: 'daemon', pid, rss: heapUsed * 2, heapUsed,
        external: null, arrayBuffers: null, cpuCores: null,
      }));
    }
    const { rows } = await reader.readProcessMemory({ since: 0 });
    expect(rows.map(({ pid, samples, heapUsed, external }) => ({ pid, samples, heapUsed, external: external.growth }))).toEqual([
      { pid: 2, samples: 7, heapUsed: { earlyLow: 100, lateLow: 100, high: 800, growth: 0 }, external: null },
      { pid: 1, samples: 7, heapUsed: { earlyLow: 100, lateLow: 400, high: 950, growth: 300 }, external: null },
    ]);
    expect(rows.map(row => row.rss.growth)).toEqual([0, 600]);
    expect((await reader.readResourceSeries({ since: 0, bucketMs: 10_000 })).rows).toMatchObject([{ heapUsedMin: 100, heapUsedMax: 950 }]);
  });

  it('reads the memory SQLite holds, and says nothing about growth from one reading', async () => {
    const { store, reader } = open();
    const reading = { ts: 1_000, role: 'daemon', pid: 1, rss: 100, sqliteMemoryUsed: 40 } as const;
    store.recordResourceSample({ ...reading, traceId: 't1' });
    store.recordResourceSample({ ...reading, traceId: 't2' });
    expect((await reader.readProcessMemory({ since: 0 })).rows).toMatchObject([
      { samples: 1, sqlite: { earlyLow: 40, lateLow: 40, high: 40, growth: null }, heapUsed: { high: null, growth: null } },
    ]);
  });

  it('clears only what is from before the given time', async () => {
    const { store, reader } = open();
    store.signals.record({ kind: 'freeze', at: 1_000, role: 'daemon', operation: null, durationMs: 1 });
    store.signals.record({ kind: 'freeze', at: 5_000, role: 'daemon', operation: null, durationMs: 2 });
    await store.clear({ before: 2_000 });
    expect((await reader.readFreezes({ since: 0 })).rows).toMatchObject([{ durationMs: 2 }]);
  });

  it('prefers a job name limit, then the query, then the store', async () => {
    const { store } = open();
    store.signals.record(job);
    await store.flush({});
    const stuck = async (limits: { afterMs?: number; byName?: Record<string, number> }, stuckAfterMs?: number) => {
      const reader = createTraceObservabilityReader({ path, now: () => 11_000, stuck: limits });
      return (await reader.readJobs({ since: 0, ...(stuckAfterMs === undefined ? {} : { stuckAfterMs }) })).rows[0]?.stuck;
    };
    expect(await stuck({ afterMs: 5_000 })).toBe(true);
    expect(await stuck({ afterMs: 5_000 }, 60_000)).toBe(false);
    expect(await stuck({ byName: { import: 5_000 } }, 60_000)).toBe(true);
  });

  it('saves each report that arrives without an ID under one of its own', async () => {
    const { store, reader } = open();
    const unidentified = { errorId: 'ERR-0000-0000-0000-0000', operation: 'save', message: 'failed' };
    store.recordError({ ...unidentified, occurredAt: 1_000 });
    store.recordError({ ...unidentified, occurredAt: 2_000 });
    expect((await reader.readErrorGroups({ since: 0 })).rows).toMatchObject([{ count: 2 }]);
    expect(failures).toEqual([]);
  });

  it('groups errors and leaves unrecorded run figures null', async () => {
    const { store, reader } = open();
    store.recordError({ errorId: 'e1', operation: 'save', message: 'failed again', occurredAt: 1_000 });
    store.recordError({ errorId: 'e2', operation: 'save', message: 'failed again', occurredAt: 2_000 });
    expect((await reader.readErrorGroups({ since: 0 })).rows).toMatchObject([
      { count: 2, message: 'failed again', firstSeenAt: 1_000, lastSeenAt: 2_000, origin: null, location: null },
    ]);
    // An error with no origin is none of the ones left out.
    expect((await reader.readErrorGroups({ since: 0, excludeOrigins: ['page', 'window'] })).rows).toMatchObject([{ count: 2 }]);
    using trace = openTestTraceDatabase(path);
    await trace.db.run({
      sql: `INSERT INTO runs (app, scenario, "commit", trace_id, started_at) VALUES ('test', 'unit', 'abc', 't1', 1000)`,
    });
    expect((await reader.readAiRuns({ since: 0 })).rows).toMatchObject([
      { agentId: 'unknown', usage: null, waitedMs: null, retries: null, outcome: null },
    ]);
    expect((await reader.readAiTotals({ since: 0 })).rows).toMatchObject([{ runs: 1, retries: null, firstReplySamples: 0, waitedSamples: 0, waitedP50Ms: null }]);
    expect(failures).toEqual([]);
  });

  it('gives a run the input of its first turn when the run started without one', async () => {
    const { store } = open('full');
    store.recordAiTrace({ event: { kind: 'run_started', traceId: 't1', runId: 'r1', at: 1000, agentId: 'agent',
      provider: null, model: null, sessionId: null, input: null, tags: [] } });
    store.recordAiTrace({ event: { kind: 'model_turn', traceId: 't1', turnId: 'turn1', index: 0, startedAt: 1000, endedAt: 1100, model: 'm',
      input: { chars: 5, text: 'hello' }, output: null, reasoning: null, usage: null, costUsd: null, costSource: null,
      ttftMs: null, stopReason: null, error: null } });
    await store.flush({});
    using trace = openTestTraceDatabase(path);
    expect(await trace.db.query({ sql: 'SELECT model, input_chars, input_text FROM runs' }))
      .toEqual([{ model: 'm', input_chars: 5, input_text: 'hello' }]);
  });

  it('reads tool failure reasons and recovery for the owning run', async () => {
    const { store, reader } = open();
    store.recordAiTrace({ event: { kind: 'run_started', traceId: 't1', runId: 'r1', at: 1000, agentId: 'agent',
      provider: null, model: null, sessionId: null, input: null, tags: [] } });
    await store.flush({});
    using trace = openTestTraceDatabase(path);
    await trace.db.run({
      sql: `INSERT INTO tool_calls (app, scenario, "commit", trace_id, tool_call_id, turn_id, name,
        started_at, ended_at, is_error, failure_stage) VALUES
        ('test', 'unit', 'abc', 't1', 'c1', 'turn', 'read', 1100, 1200, 1, 'validation'),
        ('test', 'unit', 'abc', 't1', 'c2', 'turn', 'read', 1200, 1300, 0, NULL),
        ('other', 'unit', 'abc', 't1', 'c3', 'turn', 'read', 1300, 1400, 1, 'outside')`,
    });
    expect((await reader.readAiRuns({ since: 0 })).rows).toMatchObject([{
      toolCalls: 2, toolErrors: 1,
      toolFailure: { lastFailedAt: 1200, stillFailing: false, reasons: [{ text: 'validation', count: 1, lastAt: 1200 }] },
    }]);
  });

  it('lists the errors of one group newest first, with their stacks', async () => {
    const { store, reader } = open();
    store.recordError({ errorId: 'e1', operation: 'save', message: 'first', stack: 'Error: first', occurredAt: 1_000 });
    store.recordError({ errorId: 'e2', operation: 'load', message: 'other', occurredAt: 2_000 });
    store.recordError({ errorId: 'e3', operation: 'save', message: 'first', occurredAt: 3_000 });
    const groups = (await reader.readErrorGroups({ since: 0 })).rows;
    const groupId = groups.find(group => group.count === 2)!.groupId;
    expect((await reader.readErrorOccurrences({ since: 0, groupId })).rows).toMatchObject([
      { errorId: 'e3', stack: null }, { errorId: 'e1', stack: 'Error: first' },
    ]);
  });

  it('reads as empty and records nothing when the trace is off', async () => {
    const trace = openAppTrace({ appName: 'test', dataDir: folder, development: false });
    expect(trace.signals).toBeUndefined();
    expect(await trace.timings.readJobs?.()).toEqual({ rows: [], truncated: false, recording: false });
    expect(await trace.timings.readJobTotals?.()).toMatchObject({ queued: 0, stuck: null, recording: false });
    await trace.dispose();
  });

  it('opens a file written by the first schema version', async () => {
    {
      using old = openTestTraceDatabase(path);
      await old.db.exec({ sql: V1_SCHEMA });
    }
    const { store, reader } = open();
    expect((await reader.readResourceSamples({ since: 0 })).rows).toEqual([]);
    expect((await reader.readErrorGroups({ since: 0 })).rows).toEqual([]);

    store.signals.record(job);
    expect((await reader.readJobs({ since: 0 })).rows).toMatchObject([{ jobId: 'j1' }]);
    expect(failures).toEqual([]);
  });
});

it('projects model turns and named tools into a trace in start order with startup stages', async () => {
  const { store, reader } = open();
  const traceId = 'run-steps';
  store.recordSpan({ spanId: 'prepare', parentSpanId: null, traceId, kind: 'startup', name: 'agent.prepare', startedAt: 100 });
  store.finishSpan({ spanId: 'prepare', endedAt: 110, outcome: 'ok', failed: false });
  store.recordAiTrace({ event: { kind: 'model_turn', traceId, turnId: 'turn-1', index: 0, startedAt: 120, endedAt: 180,
    model: 'test-model', input: null, output: null, reasoning: null, usage: null, costUsd: null, costSource: null,
    ttftMs: null, stopReason: null, error: null } });
  store.recordAiTrace({ event: { kind: 'tool_call', traceId, toolCallId: 'call-1', turnId: 'turn-1', name: 'inspect_status',
    input: null, output: null, isError: true, errorClass: 'execution', errorText: 'Service did not respond', startedAt: 140, endedAt: 150 } });

  const result = await reader.readTraceSpans({ traceId });
  expect(result.spans).toMatchObject([
    { kind: 'startup', name: 'agent.prepare', durationMs: 10 },
    { kind: 'turn', name: 'test-model', durationMs: 60 },
    { kind: 'tool_call', name: 'inspect_status', reason: 'Service did not respond', durationMs: 10, failed: true },
  ]);
  expect(result.spans[2]?.parentSpanId).toBe(result.spans[1]?.spanId);
  expect(await reader.readTraceSpans({ traceId, limit: 2 })).toEqual({ spans: result.spans.slice(0, 2), truncated: true });
});

it('gives a failed tool call the input it was recorded with, cut to fit, and no other step any', async () => {
  const { store, reader } = open('full');
  const traceId = 'run-inputs';
  const call = (toolCallId: string, text: string, isError: boolean, startedAt: number) => store.recordAiTrace({ event: {
    kind: 'tool_call', traceId, toolCallId, turnId: 'turn-1', name: toolCallId, input: { chars: text.length, text }, output: null,
    isError, errorClass: isError ? 'execution' : null, startedAt, endedAt: startedAt + 1 } });
  call('worked', '{"ok":true}', false, 100);
  call('failed', '{"path":"a"}', true, 200);
  call('long', 'x'.repeat(2_001), true, 300);

  const { spans } = await reader.readTraceSpans({ traceId });
  expect(spans.map(span => [span.name, span.input])).toEqual([
    ['worked', undefined], ['failed', '{"path":"a"}'], ['long', `${'x'.repeat(2_000)}\u2026`],
  ]);
});

it('reports total prompt input consistently for usage that credits cache separately or inside input', async () => {
  const { store, reader } = open();
  for (const [agentId, inputTokens] of [['claude', 13], ['codex', 29], ['opencode', 13]] as const) {
    store.recordAiTrace({ event: { kind: 'run_started', traceId: agentId, runId: agentId, at: 100,
      agentId, provider: agentId, model: 'test-model', sessionId: null, input: null, tags: [] } });
    store.recordAiTrace({ event: { kind: 'model_turn', traceId: agentId, turnId: 'turn-1', index: 0, startedAt: 120, endedAt: 180,
      model: 'test-model', input: null, output: null, reasoning: null, costUsd: null, costSource: null,
      usage: { inputTokens, outputTokens: 4, cacheReadTokens: 11, cacheWriteTokens: 5, reasoningTokens: null },
      ttftMs: null, stopReason: null, error: null } });
    store.recordAiTrace({ event: { kind: 'run_finished', traceId: agentId, at: 180, outcome: 'succeeded', error: null,
      totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens, outputTokens: 4, costUsd: null } } });
    const query = { since: 0, agentId };
    expect((await reader.readAiRuns(query)).rows).toMatchObject([{ usage: { inputTokens: 29, cacheReadTokens: 11, cacheWriteTokens: 5 } }]);
    expect((await reader.readAiTotals(query)).rows).toMatchObject([{ usage: { inputTokens: 29, cacheReadTokens: 11, cacheWriteTokens: 5 } }]);
  }
});

describe('first activity and first text', () => {
  it.each([{ chars: 6 }, null])('takes both from recorded turns with output %j', async (output) => {
    const { store, reader } = open();
    store.recordAiTrace({ event: { kind: 'run_started', traceId: 'life', runId: 'r', at: 1_000, agentId: 'a', provider: null,
      model: null, sessionId: null, input: null, tags: [] } });
    store.recordAiTrace({ event: { kind: 'model_turn', traceId: 'life', turnId: 'turn', index: 0, startedAt: 1_100, endedAt: 1_900,
      model: null, input: null, output, reasoning: null, usage: null, costUsd: null, costSource: null,
      ttftMs: 500, firstEventMs: 40, stopReason: null, error: null } });
    const { rows } = await reader.readAiRuns({ since: 0 });
    expect(rows).toMatchObject([{ runId: 'r', firstActivityMs: 140, firstReplyMs: 600 }]);
    expect(failures).toEqual([]);
  });
});

describe('why something failed', () => {
  it('names each failing job and agent with its reason and whether a later one succeeded', async () => {
    const { store, reader } = open();
    const ended = (jobId: string, name: string, at: number, errorCode: string | null) => store.signals.record({
      ...job, jobId, name, at, endedAt: at, state: errorCode === null ? 'succeeded' : 'failed', errorCode,
    });
    ended('a', 'import', 1_000, 'timeout');
    ended('b', 'import', 2_000, null);
    ended('c', 'export', 3_000, 'disk full');
    expect((await reader.readJobTotals({ since: 0 })).failures).toEqual([
      { name: 'export', runs: 1, failed: 1, failure: {
        lastFailedAt: 3_000, stillFailing: true, reasons: [{ text: 'disk full', count: 1, lastAt: 3_000 }] } },
      { name: 'import', runs: 2, failed: 1, failure: {
        lastFailedAt: 1_000, stillFailing: false, reasons: [{ text: 'timeout', count: 1, lastAt: 1_000 }] } },
    ]);
    expect((await reader.readJobTotals({ since: 0, activeFailures: true })).failures?.map(row => row.name)).toEqual(['export']);
    const run = (traceId: string, at: number, outcome: 'succeeded' | 'failed') => {
      store.recordAiTrace({ event: { kind: 'run_started', traceId, runId: traceId, at, agentId: 'helper',
        provider: null, model: null, sessionId: null, input: null, tags: [] } });
      store.recordAiTrace({ event: { kind: 'run_finished', traceId, at: at + 1, outcome,
        error: outcome === 'failed' ? { message: 'agent stopped', code: 'E_START' } : null,
        totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } });
    };
    run('r1', 4_000, 'failed');
    run('r2', 5_000, 'succeeded');
    expect((await reader.readAiTotals({ since: 0 })).rows[0]?.failure).toEqual(
      { lastFailedAt: 4_000, stillFailing: false, reasons: [{ text: 'agent stopped', count: 1, lastAt: 4_000 }] });
    run('older-failed', 3_500, 'failed');
    await store.flush({});
    const limited = createTraceObservabilityReader({ path, maxSamples: 1, now: () => NOW });
    expect((await limited.readAiTotals({ since: 0, outcome: 'failed' })).rows).toMatchObject([{
      runs: 1, failedRuns: 1, sampled: true, failure: { stillFailing: false, reasons: [{ text: 'agent stopped', count: 1 }] },
    }]);
    expect(failures).toEqual([]);
  });
});

it('uses the last AI run to settle, despite newer running or cancelled runs', async () => {
  const { store, reader } = open();
  const start = (id: string, at: number) => store.recordAiTrace({ event: {
    kind: 'run_started', traceId: id, runId: id, at, agentId: 'helper',
    provider: null, model: null, sessionId: null, input: null, tags: [],
  } });
  const finish = (id: string, at: number, outcome: 'succeeded' | 'failed' | 'cancelled') =>
    store.recordAiTrace({ event: { kind: 'run_finished', traceId: id, at, outcome, error: null,
      totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null },
    } });
  start('long', 1_000);
  start('failed', 2_000);
  finish('failed', 3_000, 'failed');
  start('cancelled', 4_000);
  finish('cancelled', 5_000, 'cancelled');
  start('running', 6_000);
  expect((await reader.readAiTotals({ since: 0 })).rows[0]?.failure?.stillFailing).toBe(true);

  expect((await reader.readAiTotals({ since: 0, activeFailures: true })).rows).toMatchObject([
    { agentId: 'helper', failure: { stillFailing: true } },
  ]);

  finish('long', 7_000, 'succeeded');
  expect((await reader.readAiTotals({ since: 0 })).rows[0]?.failure?.stillFailing).toBe(false);
  expect((await reader.readAiTotals({ since: 0, activeFailures: true })).rows).toEqual([]);
});


it('keeps full capture in the trace without returning it through observability reads', async () => {
  const { store, reader } = open('full');
  const captured = 'captured-fixture';
  const text = { chars: captured.length, text: captured };
  const traceId = 'trace';
  store.recordAiTrace({ event: { kind: 'run_started', traceId, runId: 'run', at: 1, agentId: 'helper',
    provider: null, model: null, sessionId: null, input: text, tags: [] } });
  store.recordAiTrace({ event: { kind: 'model_turn', traceId, turnId: 'turn', index: 0, startedAt: 2, endedAt: 3,
    model: null, input: text, output: text, reasoning: text, usage: null, costUsd: null, costSource: null,
    ttftMs: null, stopReason: null, error: captured, errorIsOutput: true } });
  store.recordAiTrace({ event: { kind: 'tool_call', traceId, toolCallId: 'call', turnId: 'turn', name: 'read',
    input: null, output: text, isError: true, errorClass: 'execution', startedAt: 2, endedAt: 3 } });
  store.recordAiTrace({ event: { kind: 'run_finished', traceId, at: 4, outcome: 'failed',
    error: { message: captured, code: 'E_RUN', messageIsOutput: true },
    totals: { turns: 1, toolCalls: 1, toolErrors: 1, inputTokens: null, outputTokens: null, costUsd: null } } });
  await store.flush({});
  using database = openTestTraceDatabase(path);
  expect(await database.db.query({ sql: 'SELECT input_text FROM runs' })).toEqual([{ input_text: captured }]);
  const groups = await reader.readErrorGroups({ since: 0 });
  const read = await Promise.all([
    reader.readTimings({ since: 0 }), reader.readAiRuns({ since: 0 }), reader.readAiTotals({ since: 0 }),
    reader.readErrorOccurrences({ groupId: groups.rows[0]!.groupId, since: 0 }),
  ] as const);
  expect(JSON.stringify([groups, read])).not.toContain(captured);
  expect(read[0].rows.find(row => row.kind === 'tool_call')?.failure?.reasons).toEqual([
    { text: 'execution', count: 1, lastAt: 2 },
  ]);
});

it('masks linked evidence already stored and written later using the report secrets', async () => {
  const { store, reader } = open();
  const marker = 'private-fixture';
  const writeSpan = (spanId: string, traceId = 'trace') => {
    store.recordSpan({ spanId, traceId, parentSpanId: null, kind: 'operation', name: `load:${marker}`,
      attributes: { category: marker }, startedAt: 1_000 });
    store.finishSpan({ spanId, endedAt: 1_001, outcome: 'failed', failed: true, errorMessage: marker });
  };
  writeSpan('earlier');
  await store.flush({});
  store.recordError({ errorId: 'incident', traceId: 'trace', operation: 'load',
    message: `Unavailable: ${marker}`, occurredAt: 1_001, exactSecrets: [marker] });
  writeSpan('later');
  writeSpan('unrelated', 'other');
  await store.flush({});
  using database = openTestTraceDatabase(path);
  await database.db.run({ sql: `INSERT INTO spans(app,scenario,"commit",span_id,trace_id,kind,name,started_at)
    VALUES (?,?,'another-release','other-span','trace','operation',?,1000)`, params: [tags.app, tags.scenario, marker] });
  const report = await reader.readError({ errorId: 'incident' });
  expect(report.steps?.spans).toHaveLength(2);
  expect(JSON.stringify(report)).not.toContain(marker);
  const rows = await database.db.query({ sql: 'SELECT trace_id, name, attributes, error_message FROM spans WHERE "commit" = ?', params: [tags.commit] });
  expect(JSON.stringify(rows.filter(row => row.trace_id === 'trace'))).not.toContain(marker);
  expect(JSON.stringify(rows.filter(row => row.trace_id === 'other'))).toContain(marker);
});

it('discloses when a large legacy run has more steps than the AI read counts', async () => {
  const { store, reader } = open();
  store.recordAiTrace({ event: { kind: 'run_started', traceId: 'legacy-run', runId: 'run', at: 1, agentId: 'helper',
    provider: null, model: null, sessionId: null, input: null, tags: [] } });
  await store.flush({});
  using database = openTestTraceDatabase(path);
  await database.db.run({ sql: `WITH RECURSIVE steps(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM steps WHERE i < 1010)
    INSERT INTO turns(app,scenario,"commit",trace_id,turn_id,started_at)
    SELECT ?,?,?,'legacy-run',CAST(i AS TEXT),i+1 FROM steps`, params: [tags.app, tags.scenario, tags.commit] });
  expect(await reader.readAiRuns({ since: 0 })).toMatchObject({
    truncated: true, rows: [{ runId: 'run', stepsSampled: true, turns: 1_000 }],
  });
});

it('drops invalid identity attributes while keeping the rest of a span', async () => {
  const { store } = open();
  store.recordSpan({ spanId: 'existing-span', traceId: 'trace', parentSpanId: null, kind: 'operation', name: 'save',
    attributes: { 'agent.run.id': '', 'gen_ai.conversation.id': ' ', good: 5 }, startedAt: 1_000 });
  await store.flush({});
  using trace = openTestTraceDatabase(path);
  expect(await trace.db.query({ sql: 'SELECT attributes FROM spans' })).toEqual([{ attributes: '{"good":5}' }]);
  expect(store.droppedWrites({})).toBe(0);
});

it('gives a rare error its own group and occurrences even behind a storm', async () => {
  const { store } = open();
  const reader = createTraceObservabilityReader({ path, beforeRead: () => store.flush({}), maxSamples: 2, now: () => NOW });
  store.recordError({ errorId: 'rare', operation: 'restore', message: 'rare', occurredAt: 100, thrown: new TypeError('rare'), origin: 'server' });
  for (let i = 0; i < 12; i++) {
    store.recordError({ errorId: `storm-${i}`, operation: 'save', message: 'repeat', occurredAt: 200 + i, thrown: new Error('repeat'), origin: 'server' });
  }
  const groups = await reader.readErrorGroups({ since: 0 });
  expect(groups.truncated).toBe(false);
  expect(groups.rows).toMatchObject([
    { count: 12, firstSeenAt: 200, lastSeenAt: 211, versions: [{ appVersion: null, count: 12 }] },
    { count: 1, firstSeenAt: 100, lastSeenAt: 100 },
  ]);
  expect(await reader.readErrorOccurrences({ since: 0, groupId: groups.rows[1]!.groupId }))
    .toMatchObject({ rows: [{ errorId: 'rare' }], truncated: false });
});

it('merges legacy and current occurrences with the same public error group', async () => {
  const { store, reader } = open();
  const error = { operation: 'save', message: 'failed' };
  store.recordError({ ...error, errorId: 'legacy', occurredAt: 100 });
  store.recordError({ ...error, errorId: 'current', occurredAt: 200, origin: 'server' });
  const groups = await reader.readErrorGroups({ since: 0 });
  expect(groups.rows).toMatchObject([{ count: 2, firstSeenAt: 100, lastSeenAt: 200 }]);
  expect((await reader.readErrorOccurrences({ since: 0, groupId: groups.rows[0]!.groupId })).rows)
    .toMatchObject([{ errorId: 'current' }, { errorId: 'legacy' }]);
});

it('routes retained window errors without origin to Browser errors', async () => {
  const { store, reader } = open();
  store.recordError({ errorId: 'page', operation: 'window.error', message: 'Chart failed', occurredAt: 100 });
  store.recordError({ errorId: 'window', operation: 'window.unhandled_rejection', message: 'Page action failed', occurredAt: 120 });
  store.recordError({ errorId: 'explicit', operation: 'window.error', message: 'Server fixture failed', origin: 'server', occurredAt: 140 });
  store.recordError({ errorId: 'server', operation: 'save', message: 'Write failed', occurredAt: 160 });
  const origins = ['page', 'window', 'browser'];
  expect((await reader.readErrorGroups({ since: 0, origins })).rows).toMatchObject([
    { origin: 'window', message: 'Page action failed' }, { origin: 'window', message: 'Chart failed' },
  ]);
  expect((await reader.readErrorGroups({ since: 0, excludeOrigins: origins })).rows).toMatchObject([
    { origin: null, message: 'Write failed' }, { origin: 'server', message: 'Server fixture failed' },
  ]);
});

it('splits different messages in one operation even when past reports already shared a group', async () => {
  const { store, reader } = open();
  const report = (id: string, message: string, at: number) => store.recordError({
    errorId: id, operation: 'save', message, thrown: Object.assign(new Error(message), { stack: undefined }),
    occurredAt: at, origin: 'server',
  });
  report('full', 'disk full', 100);
  report('locked', 'file locked', 200);
  report('full-again', 'disk full', 300);
  const groups = (await reader.readErrorGroups({ since: 0 })).rows;
  expect(groups).toMatchObject([{ message: 'disk full', count: 2 }, { message: 'file locked', count: 1 }]);
  expect(groups[0]?.groupId).not.toBe(groups[1]?.groupId);
  expect((await reader.readErrorOccurrences({ since: 0, groupId: groups[0]!.groupId })).rows).toMatchObject([
    { errorId: 'full-again' }, { errorId: 'full' },
  ]);
  expect((await reader.readErrorOccurrences({ since: 0, groupId: groups[1]!.groupId })).rows).toMatchObject([{ errorId: 'locked' }]);
});

it.each([false, true])('keeps one named tool incident when the trace arrives first: %s', async traceFirst => {
  const { store, reader } = open();
  const id = 'ERR-111A-222B-333C-444D';
  const reason = 'Disk full';
  const stack = `Error: ${reason}\n    at write (https://example.test/writer.js:1:2)`;
  const recordIncident = () => store.recordError({
    errorId: id, operation: 'tool.call', message: reason, stack, occurredAt: 100,
    thrown: Object.assign(new Error(reason), { stack }), attributes: { 'tool.id': 'save_file' },
  });
  const recordTool = () => {
    const recorder = createAiTraceRecorder({ runId: 'run', agentId: 'agent', sink: createSqliteAiTraceSink({ store }) }, { now: () => 200 });
    recorder.start({});
    recorder.observe({ type: 'tool_use', id: 'call', name: 'save_file' });
    const receipt = traceFirst
      ? `The tool could not finish. Share the error reference with support. (error ${id})`
      : `Error ${id}: ${reason}`;
    recorder.observe({ type: 'tool_result', toolUseId: 'call', isError: true, content: receipt });
    recorder.finish({ outcome: 'succeeded' });
  };
  if (traceFirst) { recordTool(); recordIncident(); }
  else { recordIncident(); recordTool(); }
  const groups = (await reader.readErrorGroups({ since: 0 })).rows;
  expect(groups).toMatchObject([{ message: 'save_file: Disk full', count: 1 }]);
  expect((await reader.readErrorOccurrences({ since: 0, groupId: groups[0]!.groupId })).rows)
    .toMatchObject([{ errorId: id, message: reason, stack }]);
});

it('groups repeated tool failures by reason without dropping incident references from the occurrences', async () => {
  const { store, reader } = open();
  const save = (id: string, tool: string, at: number) => store.recordError({
    errorId: id, operation: 'tool.call', message: `Error ${id}: Disk full`,
    occurredAt: at, attributes: { 'tool.id': tool },
  });
  save('ERR-111A-222B-333C-444D', 'save_file', 100);
  save('ERR-555A-666B-777C-888D', 'save_file', 200);
  save('ERR-111F-222E-333D-444C', 'copy_file', 300);
  const groups = (await reader.readErrorGroups({ since: 0 })).rows;
  expect(groups).toMatchObject([
    { message: 'copy_file: Disk full', count: 1 }, { message: 'save_file: Disk full', count: 2 },
  ]);
  expect((await reader.readErrorOccurrences({ since: 0, groupId: groups[1]!.groupId })).rows).toMatchObject([
    { message: 'Error ERR-555A-666B-777C-888D: Disk full' }, { message: 'Error ERR-111A-222B-333C-444D: Disk full' },
  ]);
});

function release(commit: string) {
  const store = createSqliteTraceStore({
    open: ({ path: file }) => openTestTraceDatabase(file).db, path, tags: { ...tags, commit },
  });
  closers.push(() => store.close({}));
  return store;
}

function recordRelease(store: ReturnType<typeof release>, { count, duration, error }: {
  count: number; duration: number; error: string;
}): void {
  for (let index = 0; index < count; index += 1) {
    const spanId = `span-${index}`;
    const startedAt = 1_000 + index;
    store.recordSpan({ spanId, traceId: spanId, parentSpanId: null, kind: 'operation', name: 'load', startedAt });
    store.finishSpan({ spanId, endedAt: startedAt + duration, outcome: 'succeeded', failed: false });
  }
  for (const id of ['first', 'second']) {
    store.recordError({ errorId: `${error}-${id}`, occurredAt: 1_500, operation: error, message: 'Internal incident detail' });
  }
}

it('compares commits, suppresses weak signals, and reads a saved baseline after its records expire', async () => {
  const baseline = release('previous');
  const candidate = release('current');
  recordRelease(baseline, { count: 6, duration: 20, error: 'old' });
  recordRelease(candidate, { count: 6, duration: 35, error: 'new' });
  await baseline.flush({});
  await candidate.flush({});
  const source = { path, now: () => NOW };
  const reader = createTraceObservabilityReader(source);
  const query = { releaseKind: 'commit', baseline: 'previous', candidate: 'current', minCount: 5 } as const;
  const live = await reader.readVersionComparison(query);
  expect(live).toMatchObject({
    baseline: { timingCount: 6, errorCount: 2 }, candidate: { timingCount: 6, errorCount: 2 },
    slowdowns: [{ baseline: { p95Ms: 20 }, candidate: { p95Ms: 35 } }], newErrors: [{ count: 2 }],
    baselineSavedAt: null,
  });
  expect(await reader.readVersionComparison({ ...query, minCount: 7 })).toMatchObject({ slowdowns: [], newErrors: [] });
  expect(await baseline.saveVersionBaseline(source, query)).toEqual({ savedAt: NOW });

  // Only retained detail is gone. The next connection must still be able to compare the snapshot.
  using trace = openTestTraceDatabase(path);
  await trace.db.exec({ sql: "DELETE FROM spans WHERE \"commit\" = 'previous'; DELETE FROM errors WHERE \"commit\" = 'previous'" });
  const reopened = createTraceObservabilityReader(source);
  expect(await reopened.readVersionComparison(query)).toEqual({ ...live, baselineSavedAt: NOW });
  expect(JSON.stringify(live)).not.toContain('Internal incident detail');

  await baseline.clear({});
  expect(await reopened.readVersionComparison(query)).toMatchObject({ baselineSavedAt: null, baseline: { timingCount: 0 } });
});

it('does not flag new errors or save a baseline when the reader cut the sample short', async () => {
  const baseline = release('previous');
  const candidate = release('current');
  recordRelease(baseline, { count: 6, duration: 20, error: 'old' });
  recordRelease(candidate, { count: 6, duration: 35, error: 'new' });
  await baseline.flush({});
  await candidate.flush({});
  const source = { path, now: () => NOW, maxSamples: 1 };
  const query = { releaseKind: 'commit', baseline: 'previous', candidate: 'current', minCount: 1 } as const;
  expect(await createTraceObservabilityReader(source).readVersionComparison(query)).toMatchObject({
    baseline: { truncated: true }, candidate: { truncated: true }, slowdowns: [], newErrors: [],
  });
  await expect(baseline.saveVersionBaseline(source, query)).rejects.toThrow('complete timing data');
});

it('does not call a known family new when a saved release baseline predates message groups', async () => {
  const baseline = release('previous');
  const candidate = release('current');
  recordRelease(baseline, { count: 1, duration: 20, error: 'save' });
  recordRelease(candidate, { count: 1, duration: 20, error: 'save' });
  await baseline.flush({});
  await candidate.flush({});
  const source = { path, now: () => NOW };
  const query = { releaseKind: 'commit', baseline: 'previous', candidate: 'current', minCount: 1 } as const;
  await baseline.saveVersionBaseline(source, query);
  using trace = openTestTraceDatabase(path);
  await trace.db.run({ sql: `UPDATE release_baselines SET snapshot = json_set(snapshot, '$.errors[0].groupId',
    substr(json_extract(snapshot, '$.errors[0].groupId'), 1, 32))` });
  expect(await createTraceObservabilityReader(source).readVersionComparison(query)).toMatchObject({
    baselineSavedAt: NOW, newErrors: [],
  });
});

it('scopes pages and jobs to the launch machine', async () => {
  const { store, reader } = open(undefined, true);
  for (const signal of signals) store.signals.record(signal);
  await store.flush({});
  using trace = openTestTraceDatabase(path);
  await trace.db.query({ sql: "UPDATE launches SET computer_model = 'MacBookPro18,3'" });
  expect.soft((await reader.readPagePaints({ since: 0, computerFamily: 'MacBookPro', arch: process.arch })).rows).toHaveLength(1);
  expect.soft((await reader.readPagePaints({ since: 0, computerFamily: 'MacMini' })).rows).toEqual([]);
  expect.soft((await reader.readJobs({ since: 0, arch: 'other' })).rows).toEqual([]);
});

it('reads crash machine details from the crashed launch', async () => {
  const { store, reader } = open(undefined, true);
  await store.flush({});
  using trace = openTestTraceDatabase(path);
  const launch = trace.sqlite.prepare('SELECT * FROM launches').get()!;
  store.signals.record({ kind: 'process_crash', crashId: 'first', at: 1000, role: 'main',
    launchId: String(launch.launch_id), appVersion: '1', reason: 'oom', exitCode: null });
  expect((await reader.readCrashes({ since: 0, arch: process.arch })).rows).toMatchObject([{
    arch: process.arch, os: process.platform, osVersion: launch.os_version, cpuModel: launch.cpu_model,
    memoryBytes: launch.memory_bytes, nodeVersion: launch.node_version, electronVersion: launch.electron_version,
  }]);
});

it('includes failed tools beyond the timeline limit when requested', async () => {
  const { store, reader } = open();
  const traceId = 'long-run';
  for (const [index, isError] of [false, true].entries()) {
    store.recordAiTrace({ event: { kind: 'tool_call', traceId, toolCallId: String(index), turnId: 'turn',
      name: isError ? 'late' : 'early', input: null, output: null, isError,
      errorClass: isError ? 'execution' : null, startedAt: index + 1, endedAt: index + 2 } });
  }
  expect(await reader.readTraceSpans({ traceId, limit: 1, includeFailedCalls: true })).toMatchObject({
    spans: [{ name: 'early' }], truncated: true, failedCalls: [{ name: 'late', failed: true }],
  });
});

it('protects a first incident after a flood while counting every repetition', async () => {
  const { store, reader } = open();
  for (let i = 1; i <= 2100; i++) {
    store.recordError({ errorId: 'common-' + i, operation: 'sync', message: 'busy', occurredAt: i });
  }
  expect(store.recordError({ errorId: 'rare', operation: 'sync', message: 'read failed', occurredAt: 2101 })).toBe(true);
  const groups = await reader.readErrorGroups({ since: 0 });
  expect(groups.rows).toMatchObject([
    { message: 'read failed', count: 1, firstSeenAt: 2101, lastSeenAt: 2101 },
    { message: 'busy', count: 2100, firstSeenAt: 1, lastSeenAt: 2100 },
  ]);
  using trace = openTestTraceDatabase(path);
  expect(trace.sqlite.prepare("SELECT error_id FROM errors WHERE error_id = 'common-1'").get()).toBeDefined();
});

it.each(['sync', 'tool.call'])('counts repeats after the queue fills and makes room for another %s failure', async operation => {
  const { store, reader } = open();
  for (let ts = 0; ts < 1920; ts++) store.recordResourceSample({ ts, role: 'daemon', pid: 1, rss: 1 });
  for (let i = 1; i <= 150; i++) {
    const errorId = 'ERR-111A-222B-333C-' + String(i).padStart(4, '0');
    const message = operation === 'tool.call' ? 'Error ' + errorId + ': busy' : 'busy';
    store.recordError({ errorId, operation, message, occurredAt: i });
  }
  expect.soft(store.recordError({ errorId: 'rare', operation, message: 'offline', occurredAt: 151 })).toBe(true);
  const groups = await reader.readErrorGroups({ since: 0 });
  expect(groups.rows).toMatchObject([
    { message: 'offline', count: 1, firstSeenAt: 151, lastSeenAt: 151 },
    { message: 'busy', count: 150, firstSeenAt: 1, lastSeenAt: 150 },
  ]);
});

it('omits failed tool arguments at the default capture level', async () => {
  const { store, reader } = open();
  const traceId = 'default-tool-input';
  store.recordAiTrace({ event: {
    kind: 'tool_call', traceId, toolCallId: 'failed', turnId: 'turn-1', name: 'failed',
    input: { chars: 7, text: 'example' }, output: null, isError: true, errorClass: 'execution',
    startedAt: 100, endedAt: 101 } });
  const { spans } = await reader.readTraceSpans({ traceId });
  expect(spans.map(span => [span.name, span.input])).toEqual([['failed', undefined]]);
});
