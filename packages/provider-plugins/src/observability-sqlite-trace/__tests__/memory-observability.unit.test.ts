import { createAiTraceRecorder, createFanOutAiTraceSink, createLazyAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { describe, expect, it } from 'vitest';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { readTraceMemory } from '../reader.js';
import { migrate } from '../schema.js';
import { createSqliteTraceStore } from '../store.js';
import { describeGuardIncident, hasOpenChatId } from '../memory-events.js';
import type { ResourceSampleRecord } from '../contract.js';
import { openTestTraceDatabase } from './trace-database.js';

function sequenceIds() {
  let next = 0;
  return ({ bytes }: { bytes: number }) => (++next).toString(16).padStart(bytes * 2, '0');
}

const tags = { app: 'test', scenario: 'memory', commit: 'one' };

function sample(index: number, extra: Partial<ResourceSampleRecord> = {}): ResourceSampleRecord {
  return { ts: 1_000 + index * 10_000, role: 'daemon', pid: 7, rss: 1_500_000_000 + index, heapUsed: 400_000_000,
    external: 10, arrayBuffers: 2, sqliteMemoryUsed: 5, eventLogRetainedBytes: 812_000_000 + index,
    traceId: 'trace-1', runId: 'run-1', turnId: 'turn-1', ...extra };
}

/** The v1 on-disk format, pinned so a migration test cannot silently test the new schema against itself. */
const V1_SCHEMA = `
CREATE TABLE runs (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, trace_id TEXT NOT NULL,
  run_id TEXT, agent_id TEXT, provider TEXT, model TEXT, session_id TEXT, started_at INTEGER, ended_at INTEGER,
  outcome TEXT, error_message TEXT, error_code TEXT, input_chars INTEGER, input_text TEXT, tags TEXT NOT NULL DEFAULT '[]',
  parent_trace_id TEXT, parent_span_id TEXT, turns INTEGER, tool_calls INTEGER, tool_errors INTEGER,
  input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL, PRIMARY KEY (app, scenario, "commit", trace_id));
CREATE TABLE turns (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  trace_id TEXT NOT NULL, turn_id TEXT NOT NULL, turn_index INTEGER, started_at INTEGER, ended_at INTEGER, model TEXT,
  input_chars INTEGER, input_text TEXT, output_chars INTEGER, output_text TEXT, reasoning_chars INTEGER,
  reasoning_text TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
  reasoning_tokens INTEGER, cost_usd REAL, cost_source TEXT, ttft_ms INTEGER, stop_reason TEXT, error_message TEXT,
  error_code TEXT, tool_call_count INTEGER, PRIMARY KEY (app, scenario, "commit", trace_id, turn_id));
CREATE TABLE tool_calls (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  trace_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, turn_id TEXT NOT NULL, name TEXT NOT NULL,
  input_chars INTEGER, input_text TEXT, output_chars INTEGER, output_text TEXT, is_error INTEGER NOT NULL DEFAULT 0,
  error_class TEXT, failure_stage TEXT, started_at INTEGER NOT NULL, ended_at INTEGER,
  PRIMARY KEY (app, scenario, "commit", trace_id, tool_call_id));
CREATE TABLE spans (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  span_id TEXT NOT NULL, trace_id TEXT, parent_span_id TEXT, kind TEXT NOT NULL, name TEXT NOT NULL,
  started_at INTEGER NOT NULL, ended_at INTEGER, outcome TEXT, failed INTEGER NOT NULL DEFAULT 0,
  attributes TEXT NOT NULL DEFAULT '{}', error_type TEXT, error_message TEXT,
  PRIMARY KEY (app, scenario, "commit", span_id));
CREATE TABLE errors (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  error_id TEXT NOT NULL, operation TEXT NOT NULL, label TEXT, level TEXT, trace_id TEXT, span_id TEXT,
  message TEXT NOT NULL, stack TEXT, attributes TEXT NOT NULL DEFAULT '{}', occurred_at INTEGER NOT NULL,
  PRIMARY KEY (app, scenario, "commit", error_id));
PRAGMA user_version = 1;`;

const V2_APPENDS = `
  CREATE TABLE resource_samples (app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
    ts INTEGER NOT NULL, role TEXT NOT NULL, pid INTEGER NOT NULL, rss INTEGER, heap_used INTEGER,
    external INTEGER, array_buffers INTEGER, sqlite_memory_used INTEGER, event_log_retained_bytes INTEGER,
    trace_id TEXT, run_id TEXT, turn_id TEXT);
  ALTER TABLE tool_calls ADD COLUMN input_bytes INTEGER;
  ALTER TABLE tool_calls ADD COLUMN output_bytes INTEGER;
  ALTER TABLE tool_calls ADD COLUMN image_count INTEGER;
  ALTER TABLE tool_calls ADD COLUMN image_bytes INTEGER;
  ALTER TABLE turns ADD COLUMN raw_frames INTEGER;
  ALTER TABLE turns ADD COLUMN raw_bytes INTEGER;
  ALTER TABLE turns ADD COLUMN events_json_bytes INTEGER;
  ALTER TABLE errors ADD COLUMN code TEXT;
  ALTER TABLE errors ADD COLUMN details TEXT;
  PRAGMA user_version = 2;
`;

describe('versioned schema migration', () => {
  it('preserves version-two memory and incident evidence when upgrading existing files', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    await db.exec({ sql: V1_SCHEMA + V2_APPENDS + `
      INSERT INTO resource_samples (app, scenario, "commit", ts, role, pid, rss)
        VALUES ('test', 'memory', 'one', 10, 'daemon', 7, 1337);
      INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at, code, details)
        VALUES ('test', 'memory', 'one', 'error-1', 'guard', 'restart', 11, 'memory_limit', '{"count":2}');
    ` });
    await migrate({ db });
    expect(await db.query({ sql: 'SELECT ts, rss FROM resource_samples' })).toEqual([{ ts: 10, rss: 1337 }]);
    expect(await db.query({ sql: 'SELECT error_id, code, details, synthetic FROM errors' })).toEqual([
      { error_id: 'error-1', code: 'memory_limit', details: '{"count":2}', synthetic: 0 },
    ]);
    expect(() => db.run({ sql: `INSERT INTO resource_samples (app, scenario, "commit", ts, role, pid)
      VALUES ('test', 'memory', 'one', 10, 'daemon', 7)` })).toThrow('UNIQUE constraint failed');
  });

  it('rolls back the strict migration if a legacy value violates its declared type', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    await db.exec({ sql: V1_SCHEMA + V2_APPENDS + `
      INSERT INTO resource_samples (app, scenario, "commit", ts, role, pid, rss)
        VALUES ('test', 'memory', 'one', 10, 'daemon', 7, 'invalid');
    ` });
    await expect(migrate({ db })).rejects.toThrow('cannot store TEXT value');
    expect(await db.query({ sql: 'PRAGMA user_version' })).toEqual([{ user_version: 2 }]);
    expect(await db.query({ sql: 'SELECT rss FROM resource_samples' })).toEqual([{ rss: 'invalid' }]);
  });

  it('keeps v1 rows, adds the memory table and payload columns, and runs only once', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    await db.exec({ sql: V1_SCHEMA });
    await db.exec({ sql: `INSERT INTO turns (app, scenario, "commit", trace_id, turn_id, output_text)
      VALUES ('test', 'memory', 'one', 'trace-1', 'turn-1', 'kept');` });

    await migrate({ db });
    await migrate({ db });

    expect(await db.query({ sql: 'PRAGMA user_version' })).toEqual([{ user_version: 4 }]);
    expect((await db.query({ sql: 'PRAGMA table_list' })).filter(row => row.schema === 'main' && row.name !== 'sqlite_schema')
      .map(row => [row.name, row.strict]).sort()).toEqual([
        ['errors', 1], ['resource_samples', 1], ['runs', 1], ['spans', 1], ['tool_calls', 1], ['trace_counters', 1], ['turns', 1],
      ]);
    expect(() => db.run({ sql: "UPDATE turns SET raw_bytes = 'invalid'" })).toThrow('cannot store TEXT value');
    expect(await db.query({ sql: 'SELECT output_text FROM turns' })).toEqual([{ output_text: 'kept' }]);
    expect((await db.query({ sql: 'PRAGMA table_info(tool_calls)' })).map(row => row.name))
      .toEqual(expect.arrayContaining(['input_bytes', 'output_bytes', 'image_count', 'image_bytes']));
    expect((await db.query({ sql: 'PRAGMA table_info(turns)' })).map(row => row.name))
      .toEqual(expect.arrayContaining(['raw_frames', 'raw_bytes', 'events_json_bytes']));
    expect((await db.query({ sql: 'PRAGMA table_info(errors)' })).map(row => row.name))
      .toEqual(expect.arrayContaining(['code', 'details']));
    expect((await db.query({ sql: 'PRAGMA table_info(resource_samples)' })).map(row => row.name))
      .toEqual(['app', 'scenario', 'commit', 'ts', 'role', 'pid', 'rss', 'heap_used', 'external', 'array_buffers',
        'sqlite_memory_used', 'event_log_retained_bytes', 'trace_id', 'run_id', 'turn_id']);
  });
});

describe('memory observability rows', () => {
  it('stores a resource sample with its run context and updates a repeated reading in place', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
    store.recordResourceSample(sample(0));
    store.recordResourceSample(sample(0, { rss: 999 }));
    await store.flush({});
    expect(await db.query({ sql: `SELECT ts, role, pid, rss, heap_used, sqlite_memory_used, event_log_retained_bytes,
      trace_id, run_id, turn_id FROM resource_samples` })).toEqual([{
      ts: 1_000, role: 'daemon', pid: 7, rss: 999, heap_used: 400_000_000, sqlite_memory_used: 5,
      event_log_retained_bytes: 812_000_000, trace_id: 'trace-1', run_id: 'run-1', turn_id: 'turn-1',
    }]);
  });

  it('samples through the store when the host enables resource sampling', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const timers: Array<() => void> = [];
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' }, {
      resourceSampling: {
        role: 'renderer', pid: 9, now: () => 1_234,
        readMemory: () => ({ rss: 500, heapUsed: 50 }),
        schedule: ({ work }) => { timers.push(work); return () => {}; },
      },
    });
    expect(timers).toHaveLength(1);
    timers.shift()!();
    await store.flush({});
    expect(await db.query({ sql: 'SELECT ts, role, pid, rss, heap_used FROM resource_samples' }))
      .toEqual([{ ts: 1_234, role: 'renderer', pid: 9, rss: 500, heap_used: 50 }]);
    await store.close({});
  });

  it('records each open turn and shares a timer reading across concurrent traces without overwriting either', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    let tick = () => {};
    let ts = 1;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' }, {
      resourceSampling: { role: 'daemon', now: () => ts, readMemory: () => ({ rss: 500 }),
        schedule: ({ work }) => { tick = work; return () => {}; } },
    });
    const sink = createSqliteAiTraceSink({ store });
    const a = createAiTraceRecorder({ sink, runId: 'a', agentId: 'agent' });
    const b = createAiTraceRecorder({ sink, runId: 'b', agentId: 'agent' });
    a.start({});
    b.start({});
    ts++;
    a.observe({ type: 'text_delta', delta: 'a' });
    b.observe({ type: 'text_delta', delta: 'b' });
    ts++;
    a.observe({ type: 'text_delta', delta: 'more' });
    ts++;
    tick();
    ts++;
    a.observe({ type: 'usage', usage: { input_tokens: 3 } });
    ts++;
    tick();
    ts++;
    a.finish({ outcome: 'succeeded' });
    ts++;
    tick();
    await store.flush({});
    expect(await db.query({ sql: 'SELECT ts, run_id, turn_id FROM resource_samples ORDER BY ts, run_id' })).toEqual([
      { ts: 1, run_id: 'a', turn_id: null }, { ts: 1, run_id: 'b', turn_id: null },
      { ts: 2, run_id: 'a', turn_id: 'a:turn:0' }, { ts: 2, run_id: 'b', turn_id: 'b:turn:0' },
      { ts: 4, run_id: 'a', turn_id: 'a:turn:0' }, { ts: 4, run_id: 'b', turn_id: 'b:turn:0' },
      { ts: 5, run_id: 'a', turn_id: 'a:turn:0' },
      { ts: 6, run_id: 'a', turn_id: null }, { ts: 6, run_id: 'b', turn_id: 'b:turn:0' },
      { ts: 7, run_id: 'a', turn_id: null }, { ts: 8, run_id: 'b', turn_id: 'b:turn:0' },
    ]);
    await store.close({});
  });

  it('lands host-measured turn payload sizes on the recorded turn and ignores an unknown turn', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
    store.recordAiTrace({ event: { kind: 'model_turn', traceId: 'trace-1', turnId: 'turn-1', index: 0, startedAt: 1, endedAt: 2,
      model: 'm', input: null, output: null, reasoning: null, usage: null, costUsd: null, costSource: null, ttftMs: null,
      stopReason: null, error: null } });
    const sink = createSqliteAiTraceSink({ store });
    sink.recordPayload?.({ traceId: 'trace-1', turnId: 'turn-1', rawFrames: 3, rawBytes: 900, eventsJsonBytes: 5_000 });
    sink.recordPayload?.({ traceId: 'trace-1', turnId: 'missing', rawFrames: 9, rawBytes: 9, eventsJsonBytes: 9 });
    await store.flush({});
    expect(await db.query({ sql: 'SELECT turn_id, raw_frames, raw_bytes, events_json_bytes FROM turns' }))
      .toEqual([{ turn_id: 'turn-1', raw_frames: 3, raw_bytes: 900, events_json_bytes: 5_000 }]);
  });

  it('retains neighboring SQLite writes around an empty payload and applies partial lazy updates', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const errors: unknown[] = [];
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' }, {
      onFailure: ({ error }) => errors.push(error),
    });
    const sink = createLazyAiTraceSink({
      load: async () => createFanOutAiTraceSink({ sinks: [createSqliteAiTraceSink({ store })] }),
    });
    const ids = { traceId: 'trace-1', turnId: 'turn-1' };
    const turn = { kind: 'model_turn', ...ids, index: 0, startedAt: 1, endedAt: 2,
      model: null, input: null, output: null, reasoning: null, usage: null, costUsd: null,
      costSource: null, ttftMs: null, stopReason: null, error: null } as const;
    store.recordAiTrace({ event: { ...turn, turnId: 'before-empty' } });
    store.recordTurnPayload(ids);
    store.recordAiTrace({ event: { ...turn, turnId: 'after-empty' } });
    sink.record(turn);
    sink.recordPayload?.({ ...ids, rawFrames: 0, rawBytes: 900, eventsJsonBytes: 5_000 });
    await sink.ready;
    sink.recordPayload?.({ ...ids, rawBytes: null });
    await sink.flush?.();
    expect(errors).toEqual([]);
    expect(await db.query({ sql: 'SELECT turn_id, raw_frames, raw_bytes, events_json_bytes FROM turns ORDER BY turn_id' }))
      .toEqual([
        { turn_id: 'after-empty', raw_frames: null, raw_bytes: null, events_json_bytes: null },
        { turn_id: 'before-empty', raw_frames: null, raw_bytes: null, events_json_bytes: null },
        { turn_id: 'turn-1', raw_frames: 0, raw_bytes: null, events_json_bytes: 5_000 },
      ]);
  });

  it.each([-1, NaN, Infinity, 0.5])('refuses an invalid payload counter %s before batching', value => {
    using database = openTestTraceDatabase();
    const errors: unknown[] = [];
    const store = createSqliteTraceStore({ tags, open: () => database.db, path: ':memory:' }, {
      onFailure: ({ error }) => errors.push(error),
    });
    store.recordTurnPayload({ traceId: 'trace-1', turnId: 'turn-1', rawBytes: value });
    expect(errors).toEqual([expect.objectContaining({
      code: 'INVALID_TRACE_PAYLOAD_SIZE',
      message: 'rawBytes must be a non-negative safe integer or null',
    })]);
  });

  it('records a budget cut as a budget.* span with original and kept bytes', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
    const port = createSqliteTraceObservabilityPort({ store }, { now: () => 500, mintId: sequenceIds() });
    port.recordBudget({ budget: 'event_log', originalBytes: 1_000, keptBytes: 400 });
    port.recordBudget({ budget: 'line_reassembly', originalBytes: 8, keptBytes: 8, attributes: { server: 'mcp' } });
    await store.flush({});
    expect(await db.query({ sql: 'SELECT kind, name, attributes, outcome, failed, started_at, ended_at FROM spans ORDER BY name' }))
      .toEqual([
        { kind: 'budget', name: 'budget.event_log', attributes: '{"budget.original_bytes":1000,"budget.kept_bytes":400}', outcome: 'trimmed', failed: 0, started_at: 500, ended_at: 500 },
        { kind: 'budget', name: 'budget.line_reassembly', attributes: '{"server":"mcp","budget.original_bytes":8,"budget.kept_bytes":8}', outcome: 'kept', failed: 0, started_at: 500, ended_at: 500 },
      ]);
  });

  it.each([
    [{ budget: 'Not A Label', originalBytes: 1, keptBytes: 1 }, TypeError, 'budget must be a lowercase dotted label'],
    [{ budget: 'event_log', originalBytes: -1, keptBytes: 0 }, RangeError, 'budget.originalBytes must be a non-negative safe integer'],
    [{ budget: 'event_log', originalBytes: 1, keptBytes: 2 }, RangeError, 'budget.keptBytes (2) cannot exceed budget.originalBytes (1)'],
  ] as const)('refuses an incoherent budget report (%o)', (report, ErrorType, message) => {
    using database = openTestTraceDatabase();
    const store = createSqliteTraceStore({ tags, open: () => database.db, path: ':memory:' });
    const port = createSqliteTraceObservabilityPort({ store });
    expect(() => port.recordBudget(report)).toThrow(ErrorType);
    expect(() => port.recordBudget(report)).toThrow(message);
    expect(() => port.recordBudget(report)).toThrow(expect.objectContaining({ code: "sqlite_trace_invalid_budget" }));
  });

  it('records a guard incident with its code, bounded samples and top holders under one error row', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
    const port = createSqliteTraceObservabilityPort({ store }, { now: () => 900, mintId: ({ bytes }) => 'cd'.repeat(bytes) });
    const samples = Array.from({ length: 20 }, (_, index) => sample(index));
    const holders = { openChatId: 'chat-1', largestMessageBytes: 640_000_000, eventLogBytes: 812_000_000 };
    const message = describeGuardIncident({ code: 'rss_guard_restart', holders, samples });
    // No message: the port builds the same specific line from what the guard observed.
    port.recordGuardIncident({ code: 'rss_guard_restart', samples, holders });
    await store.flush({});

    expect(message).toBe('Memory guard restart (rss_guard_restart); rss 1500.0 MB; event log 812.0 MB; open chat chat-1; largest message 640.0 MB.');
    const [row] = await db.query({ sql: 'SELECT error_id, operation, code, label, level, trace_id, span_id, message, details, attributes, occurred_at FROM errors' });
    expect(row).toMatchObject({
      error_id: 'local-cdcdcdcdcdcdcdcd', operation: 'memory.guard', code: 'rss_guard_restart', label: 'rss_guard',
      level: 'error', trace_id: null, span_id: null, message, occurred_at: 900,
    });
    expect(JSON.parse(String(row?.details))).toEqual({ holders, samples: samples.slice(-12) });
    expect(JSON.parse(String(row?.attributes))).toEqual({
      'guard.open_chat_id': 'chat-1', 'guard.largest_message_bytes': 640_000_000, 'guard.event_log_bytes': 812_000_019,
      'guard.rss_bytes': 1_500_000_019, 'guard.heap_used_bytes': 400_000_000, 'guard.sample_count': 20,
    });
  });

  it('persists canonical budget and guard evidence even when custom attributes conflict', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
    const port = createSqliteTraceObservabilityPort({ store }, { mintId: sequenceIds() });
    port.recordBudget({ budget: 'event_log', originalBytes: 100, keptBytes: 50,
      attributes: { 'budget.original_bytes': 1, 'budget.kept_bytes': 200, source: 'host' } });
    port.recordGuardIncident({ code: 'rss_guard_restart', samples: [sample(0, { eventLogRetainedBytes: 123_000_000 })],
      holders: { eventLogBytes: 456_000_000 },
      attributes: { 'guard.event_log_bytes': 0, 'guard.rss_bytes': 0, 'guard.open_chat_id': 'fake', source: 'host' } });
    await store.flush({});
    const [budget] = await db.query({ sql: 'SELECT outcome, attributes FROM spans' });
    expect(budget?.outcome).toBe('trimmed');
    expect(JSON.parse(String(budget?.attributes))).toEqual({
      'budget.original_bytes': 100, 'budget.kept_bytes': 50, source: 'host',
    });
    const [guard] = await db.query({ sql: 'SELECT message, attributes FROM errors' });
    expect(guard?.message).toBe('Memory guard restart (rss_guard_restart); rss 1500.0 MB; event log 123.0 MB.');
    expect(JSON.parse(String(guard?.attributes))).toEqual({
      'guard.event_log_bytes': 123_000_000, 'guard.rss_bytes': 1_500_000_000,
      'guard.heap_used_bytes': 400_000_000, 'guard.sample_count': 1, source: 'host',
    });
  });

  it('bounds malformed recording diagnostics even for very long or circular inputs', () => {
    using database = openTestTraceDatabase();
    const store = createSqliteTraceStore({ tags, open: () => database.db, path: ':memory:' });
    const port = createSqliteTraceObservabilityPort({ store });
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(() => port.recordBudget({ budget: 'x'.repeat(10_000), originalBytes: 1, keptBytes: 1 }))
      .toThrow(expect.objectContaining({ code: 'sqlite_trace_invalid_budget',
        message: expect.stringMatching(/^budget must be a lowercase dotted label.{0,150}$/) }));
    expect(() => port.recordGuardIncident({ code: 'rss_guard_restart', message: circular as never, samples: [], holders: {} }))
      .toThrow(expect.objectContaining({ code: 'sqlite_trace_invalid_guard',
        message: expect.stringMatching(/^guard message must be non-empty specific text/) }));
  });

  it.each([
    [{ code: 'Bad Code', message: 'why' }, TypeError, 'guard code must be a lowercase dotted label'],
    [{ code: 'rss_guard_restart', message: '  ' }, TypeError, 'guard message must be non-empty specific text'],
  ] as const)('refuses a guard incident without a usable code or message', (incident, ErrorType, message) => {
    using database = openTestTraceDatabase();
    const store = createSqliteTraceStore({ tags, open: () => database.db, path: ':memory:' });
    const port = createSqliteTraceObservabilityPort({ store });
    expect(() => port.recordGuardIncident({ ...incident, samples: [], holders: {} })).toThrow(ErrorType);
    expect(() => port.recordGuardIncident({ ...incident, samples: [], holders: {} })).toThrow(message);
    expect(() => port.recordGuardIncident({ ...incident, samples: [], holders: {} })).toThrow(
      expect.objectContaining({ code: "sqlite_trace_invalid_guard" }),
    );
  });
});

describe('memory view', () => {
  it('lines up samples, payload sizes, budget cuts and guard rows for one run', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
    const port = createSqliteTraceObservabilityPort({ store }, { now: () => 120, mintId: sequenceIds() });
    store.recordAiTrace({ event: { kind: 'run_started', traceId: 'trace-1', runId: 'run-1', at: 100, agentId: 'agent',
      provider: 'p', model: 'm', sessionId: null, input: null, tags: [] } });
    store.recordAiTrace({ event: { kind: 'model_turn', traceId: 'trace-1', turnId: 'turn-1', index: 0, startedAt: 100, endedAt: 110,
      model: 'm', input: null, output: { chars: 5, bytes: 5 }, reasoning: null, usage: null, costUsd: null, costSource: null,
      ttftMs: null, stopReason: null, error: null } });
    store.recordAiTrace({ event: { kind: 'tool_call', traceId: 'trace-1', toolCallId: 'call-1', turnId: 'turn-1', name: 'browser_take_screenshot',
      input: { chars: 5, bytes: 5, text: '{"a":1}' }, output: { chars: 10, bytes: 10, text: 'done' }, isError: false, errorClass: null,
      startedAt: 105, endedAt: 108, imageCount: 2, imageBytes: 3_000 } });
    store.recordTurnPayload({ traceId: 'trace-1', turnId: 'turn-1', rawFrames: 4, rawBytes: 700, eventsJsonBytes: 2_048 });
    store.recordResourceSample(sample(0, { ts: 101, turnId: null }));
    // The agent-run span is the bridge: its attribute names the AI run, so the reader links the
    // observability trace to trace-1 exactly as a real host's chat-turn span does.
    const agent = port.trackAgentRun({ runId: 'run-1' }, { agentName: 'chat' });
    agent.run(() => {
      port.recordBudget({ budget: 'event_log', originalBytes: 2_048, keptBytes: 1_024 });
      port.recordGuardIncident({ code: 'rss_guard_restart', message: 'Memory guard restart (rss_guard_restart); rss 1500.0 MB.',
        samples: [sample(0)], holders: { openChatId: 'chat-1' } });
    });
    agent.end({ status: 'succeeded' });
    await store.flush({});

    // Inspect actual query results at the driver boundary, including intermediate lookups.
    const fetched = new Set<string>();
    const view = await readTraceMemory({ db: { async query(input) {
      const rows = await db.query(input);
      for (const row of rows) for (const key of Object.keys(row)) fetched.add(key);
      return rows;
    } }, by: { runId: 'run-1' } });
    for (const key of ['input_text', 'output_text', 'reasoning_text', 'stack']) expect(fetched.has(key)).toBe(false);
    expect(view.run).toMatchObject([{ run_id: 'run-1', model: 'm' }]);
    expect(view.traces).toContain('trace-1');
    expect(view.samples).toMatchObject([{ ts: 101, rss: 1_500_000_000, run_id: 'run-1' }]);
    expect(view.turns).toMatchObject([{ turn_id: 'turn-1', raw_frames: 4, raw_bytes: 700, events_json_bytes: 2_048 }]);
    expect(view.toolCalls).toMatchObject([{ name: 'browser_take_screenshot', input_bytes: 5, output_bytes: 10, image_count: 2, image_bytes: 3_000 }]);
    expect(view.budgets).toMatchObject([{ kind: 'budget', name: 'budget.event_log' }]);
    expect(view.errors).toMatchObject([{ code: 'rss_guard_restart', operation: 'memory.guard' }]);
    expect(view.traces).toHaveLength(2);
    expect(view.notice).toBeUndefined();
  });

  it('reads a v1 file with a notice instead of failing on the missing sample table', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    await db.exec({ sql: V1_SCHEMA });
    await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, run_id, started_at)
      VALUES ('test', 'memory', 'one', 'trace-1', 'run-1', 10);` });
    const view = await readTraceMemory({ db, by: { runId: 'run-1' } });
    expect(view.traces).toEqual(['trace-1']);
    expect(view.samples).toEqual([]);
    expect(view.notice).toBe('This trace file has no memory samples (schema v1); open it once with a current app to migrate it.');
  });

  it('returns the incident row and its notice when no traced run exists', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    await migrate({ db });
    await db.exec({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
      VALUES ('test', 'memory', 'one', 'ERR-1', 'boot', 'config missing', 40);` });
    const view = await readTraceMemory({ db, by: { incidentId: 'ERR-1' } });
    expect(view).toMatchObject({
      traces: [], samples: [], toolCalls: [], budgets: [],
      errors: [{ error_id: 'ERR-1' }],
      notice: 'This incident was recorded outside a traced run.',
    });
  });
});

it('keeps nonempty chat IDs in incident metadata', () => {
  expect(hasOpenChatId('chat')).toBe(true);
  expect(hasOpenChatId(' ')).toBe(true);
  for (const id of [undefined, null, '']) expect(hasOpenChatId(id)).toBe(false);
});
