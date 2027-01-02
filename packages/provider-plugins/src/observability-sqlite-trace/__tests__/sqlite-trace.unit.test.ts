import { describe, expect, it, vi } from 'vitest';
import { createSqliteTraceStore } from '../store.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { SqliteTraceProviderConfigError } from '../configuration.js';
import plugin, { createSqliteTraceProvider } from '../index.js';
import type { SqliteTraceDatabase, SqlValue } from '../contract.js';
import type { AiTraceEvent } from '@jini-ai/core/contracts/ai-trace';
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { createFixedClock, createRecordingLogger, createSequenceIds } from '@jini-ai/core/errors/testing';
import { combineObservabilityPorts } from '@jini-ai/observability';
import { readTraceTimeline } from '../reader.js';
import { openTestTraceDatabase, V1_SCHEMA } from './trace-database.js';

interface Recorded { readonly sql: string; readonly params: readonly SqlValue[] }

function recordingDatabase({ initialVersion = 0 }: { initialVersion?: number }) {
  const statements: Recorded[] = [];
  let version = initialVersion;
  let closed = 0;
  let failNext = false;
  const db: SqliteTraceDatabase = {
    exec({ sql }) {
      statements.push({ sql, params: [] });
      if (sql.startsWith('PRAGMA user_version = ')) version = Number(sql.slice('PRAGMA user_version = '.length));
    },
    run({ sql, params = [] }) {
      if (failNext) { failNext = false; throw new Error('disk I/O error'); }
      statements.push({ sql, params });
      return 1;
    },
    query({ sql }) {
      return sql === 'PRAGMA user_version' ? [{ user_version: version }] : [];
    },
    transaction: ({ work }) => work(),
    close() { closed += 1; },
  };
  return { db, statements, writes: () => statements.filter(entry => /^(?:INSERT|UPDATE) /.test(entry.sql)),
    version: () => version, closed: () => closed, failNextWrite: () => { failNext = true; } };
}

const tags = { app: 'jini', scenario: 'checkout', commit: 'abc123' };

function runStarted(extra: Partial<Extract<AiTraceEvent, { kind: 'run_started' }>>): AiTraceEvent {
  return { kind: 'run_started', traceId: 't1', runId: 'r1', at: 1, agentId: 'agent-one', provider: 'provider-one', model: 'm',
    sessionId: null, input: null, tags: [], ...extra };
}

function openOf({ db }: ReturnType<typeof recordingDatabase>) {
  return vi.fn(async (_required: { path: string }) => db);
}

const SAVED_TAGS = 'app, scenario, "commit"';

/** A store on a real in-memory database, so a test reads what was saved and not what was sent. */
function openSaved(options: Partial<Parameters<typeof createSqliteTraceStore>[0]> = {}) {
  const memory = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => memory.db, path: ':memory:', tags, ...options });
  return {
    store,
    async rows(sql: string) {
      await store.flush({});
      return memory.sqlite.prepare(sql).all();
    },
    async [Symbol.asyncDispose]() { await store.close({}); memory[Symbol.dispose](); },
  };
}

describe('sqlite trace store', () => {
  it('opens the configured file lazily, migrates it once and closes it once', async () => {
    const fake = recordingDatabase({});
    const open = openOf(fake);
    const store = createSqliteTraceStore({ open, path: '/tmp/trace.sqlite', tags });
    expect(open).not.toHaveBeenCalled();
    store.recordAiTrace({ event: runStarted({}) });
    await store.flush({});
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ path: '/tmp/trace.sqlite' });
    expect(fake.version()).toBe(5);
    expect(fake.statements.some(entry => entry.sql.includes('CREATE TABLE IF NOT EXISTS runs'))).toBe(true);
    store.recordAiTrace({ event: { kind: 'run_finished', traceId: 't1', at: 2, outcome: 'succeeded', error: null, totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } });
    await store.flush({});
    expect(open).toHaveBeenCalledTimes(1);
    await store.close({});
    await store.close({});
    expect(fake.closed()).toBe(1);
  });

  it('saves each event in its own table with the tag columns', async () => {
    await using saved = openSaved();
    const { store } = saved;
    store.recordAiTrace({ event: runStarted({}) });
    store.recordAiTrace({ event: { kind: 'model_turn', traceId: 't1', turnId: 'turn1', index: 0, startedAt: 1, endedAt: 2, model: 'm', input: null, output: null, reasoning: null, usage: null, costUsd: null, costSource: null, ttftMs: null, stopReason: null, error: null } });
    const call = { kind: 'tool_call', traceId: 't1', toolCallId: 'call1', turnId: 'turn1', name: 'read_page', input: null, output: null, isError: false, errorClass: null, startedAt: 1, endedAt: 2 } as const;
    store.recordAiTrace({ event: { ...call, endedAt: null } });
    store.recordAiTrace({ event: call });
    expect(await saved.rows(`SELECT ${SAVED_TAGS}, trace_id, run_id, agent_id, provider, model, started_at, ended_at FROM runs`)).toEqual([
      { ...tags, trace_id: 't1', run_id: 'r1', agent_id: 'agent-one', provider: 'provider-one', model: 'm', started_at: 1, ended_at: null },
    ]);
    expect(await saved.rows(`SELECT ${SAVED_TAGS}, trace_id, turn_id, turn_index, started_at, ended_at FROM turns`)).toEqual([
      { ...tags, trace_id: 't1', turn_id: 'turn1', turn_index: 0, started_at: 1, ended_at: 2 },
    ]);
    // The second event about one call completes its row.
    expect(await saved.rows(`SELECT ${SAVED_TAGS}, trace_id, turn_id, tool_call_id, name, is_error, ended_at FROM tool_calls`)).toEqual([
      { ...tags, trace_id: 't1', turn_id: 'turn1', tool_call_id: 'call1', name: 'read_page', is_error: 0, ended_at: 2 },
    ]);
  });

  it('redacts secrets before storing text', async () => {
    // Assembled here, so that no key shape stands in the source.
    const secret = ['sk', 'test', 'abcdefghijklmnopqrstuvwxyz'].join('-');
    await using saved = openSaved({ capture: 'full' });
    saved.store.recordAiTrace({ event: runStarted({ input: { chars: secret.length, text: `key ${secret}` } }) });
    const [row] = await saved.rows('SELECT * FROM runs');
    expect(row?.input_text).toMatch(/^key \[REDACTED:[^\]]+\]$/);
    expect(JSON.stringify(row)).not.toContain(secret);
  });

  it('saves a provider attempt the run got past as recovered, and the last one as failed', async () => {
    await using saved = openSaved();
    saved.store.recordAiTrace({ event: runStarted({}) });
    saved.store.recordAiTrace({ event: { kind: 'run_finished', traceId: 't1', at: 9, outcome: 'failed', error: null,
      totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null },
      attempts: [{ attempt: 1, at: 3, code: 'RATE_LIMITED', recovered: true }, { attempt: 2, at: 8, code: 'OVERLOADED', recovered: false }] } });
    expect(await saved.rows("SELECT failed, outcome, started_at FROM spans WHERE name = 'provider.attempt' ORDER BY started_at")).toEqual([
      { failed: 0, outcome: 'recovered', started_at: 3 }, { failed: 1, outcome: 'failed', started_at: 8 },
    ]);
  });

  it('contains a failing write and reports it once', async () => {
    const fake = recordingDatabase({});
    const onFailure = vi.fn();
    const store = createSqliteTraceStore({ open: openOf(fake), path: 'trace.sqlite', tags }, { onFailure });
    fake.failNextWrite();
    store.recordAiTrace({ event: runStarted({}) });
    await expect(store.flush({})).resolves.toBeUndefined();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it.each([['metadata', 17], ['off', null]] as const)('applies %s capture to events recorded directly', async (capture, chars) => {
    await using saved = openSaved({ capture });
    saved.store.recordAiTrace({ event: runStarted({ input: { chars: 17, text: 'private user text' } }) });
    expect(await saved.rows('SELECT input_chars, input_text FROM runs')).toEqual([{ input_chars: chars, input_text: null }]);
  });

  it('closes an incompatible connection and retries opening on the next write', async () => {
    const incompatible = recordingDatabase({ initialVersion: 6 });
    const working = recordingDatabase({});
    const open = openOf(working).mockResolvedValueOnce(incompatible.db);
    const onFailure = vi.fn();
    const store = createSqliteTraceStore({ open, path: 'trace.sqlite', tags }, { onFailure });
    store.recordAiTrace({ event: runStarted({}) });
    await store.flush({});
    expect(incompatible.closed()).toBe(1);
    expect(incompatible.version()).toBe(6);
    expect(incompatible.writes()).toHaveLength(0);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      kind: 'migration_failed', 'db.sqlite.error_code': 'sqlite_trace_unsupported_schema',
      error: expect.objectContaining({
        message: 'SQLite trace could not prepare the schema: schema migration failed (code sqlite_trace_unsupported_schema). The batch was dropped.',
      }),
    });

    store.recordAiTrace({ event: runStarted({ runId: 'r2' }) });
    const closing = store.close({});
    store.recordAiTrace({ event: runStarted({ runId: 'r3' }) });
    await closing;
    expect(open).toHaveBeenCalledTimes(2);
    expect(working.writes()).toHaveLength(2);
    expect(working.writes()[0]?.params).toContain('r2');
    // The record offered while closing is counted with the one the failed open lost.
    expect(working.writes()[1]?.params).toEqual([2]);
    expect(working.closed()).toBe(1);
  });
});

describe('sqlite trace observability port', () => {
  it('saves one span per signal and errors under their own table', async () => {
    await using saved = openSaved({ errorText: 'redacted' });
    let next = 0;
    let now = 1_000;
    const port = createSqliteTraceObservabilityPort({ store: saved.store }, { now: () => now, mintId: ({ bytes }) => (++next).toString(16).padStart(bytes * 2, '0') });
    port.trackRequest({ method: 'GET', path: '/api/thing' }).end({ statusCode: 200, routePattern: '/api/thing' });
    const query = port.trackDbQuery({ system: 'sqlite' });
    now += 51;
    query.end({ operation: 'select', table: 'posts' });
    port.trackOperation({ name: 'tool.call' }).end({ outcome: 'completed', failed: false });
    port.reportError({ error: new Error('boom'), context: { operation: 'tool.call' } });
    expect(await saved.rows('SELECT kind, name, outcome, failed, started_at, ended_at FROM spans ORDER BY rowid')).toEqual([
      { kind: 'http.request', name: 'GET /api/thing', outcome: '200', failed: 0, started_at: 1_000, ended_at: 1_000 },
      { kind: 'db.query', name: 'db', outcome: 'select', failed: 0, started_at: 1_000, ended_at: 1_051 },
      { kind: 'operation', name: 'tool.call', outcome: 'completed', failed: 0, started_at: 1_051, ended_at: 1_051 },
    ]);
    expect(await saved.rows('SELECT operation, message, occurred_at FROM errors')).toEqual([{ operation: 'tool.call', message: 'boom', occurred_at: 1_051 }]);
    expect(port.supportsMetric).toBe(false);
  });

  it('saves the caller\'s verdict on a request before its status, with its own outcome label', async () => {
    await using saved = openSaved();
    const port = createSqliteTraceObservabilityPort({ store: saved.store });
    const request = (route: string, outcome: Omit<Parameters<ReturnType<typeof port.trackRequest>['end']>[0], 'routePattern'>) =>
      port.trackRequest({ method: 'GET', path: route }).end({ routePattern: route, ...outcome });
    request('/broke-off', { statusCode: 200, failed: true, outcome: 'stream_aborted' });
    // Work that failed is kept even when its route asked to leave no row.
    request('/quiet-failure', { statusCode: 200, failed: true, quietWhenFast: true });
    request('/expected-miss', { statusCode: 404, failed: false });
    request('/miss', { statusCode: 404 });
    request('/typed-label', { statusCode: 200, outcome: 'what somebody typed' });
    expect(await saved.rows(`SELECT name, outcome, failed, json_extract(attributes, '$."http.status_code"') AS status FROM spans ORDER BY rowid`)).toEqual([
      { name: 'GET /broke-off', outcome: 'stream_aborted', failed: 1, status: 200 },
      { name: 'GET /quiet-failure', outcome: '200', failed: 1, status: 200 },
      { name: 'GET /expected-miss', outcome: '404', failed: 0, status: 404 },
      { name: 'GET /miss', outcome: '404', failed: 1, status: 404 },
      { name: 'GET /typed-label', outcome: '200', failed: 0, status: 200 },
    ]);
  });

  it('preserves span attributes and links nested work to the active span', async () => {
    await using saved = openSaved();
    const port = createSqliteTraceObservabilityPort({ store: saved.store });
    const parent = port.trackOperation({ name: 'workspace.read', attributes: { 'workspace.id': 'one' } });
    const child = parent.run(() => port.trackOperation({ name: 'document.read' }));
    child.end({ outcome: 'completed', failed: false });
    parent.end({ outcome: 'completed', failed: false, attributes: { 'document.count': 1 } });
    const { traceId, spanId } = parent.traceIds!()!;
    expect(await saved.rows('SELECT name, trace_id, parent_span_id, attributes FROM spans ORDER BY rowid')).toEqual([
      { name: 'workspace.read', trace_id: traceId, parent_span_id: null, attributes: '{"workspace.id":"one","document.count":1}' },
      { name: 'document.read', trace_id: traceId, parent_span_id: spanId, attributes: '{}' },
    ]);
  });
});

describe('sqlite trace plugin', () => {
  it('registers both contracts and refuses a missing driver', () => {
    const registered: { contract?: string }[] = [];
    plugin.definition.setup({ providers: { register: (entry: { contract?: string }) => { registered.push(entry); } } } as unknown as PluginSdk);
    expect(registered.map(entry => entry.contract)).toEqual(['ai_trace', 'observability']);
    expect(() => createSqliteTraceProvider({ path: 'trace.sqlite' })).toThrow(SqliteTraceProviderConfigError);
  });
});

async function expectLinkedReporterIncident(wire: (sqlitePort: ObservabilityPort) => ObservabilityPort) {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  const sqlitePort = createSqliteTraceObservabilityPort({ store });
  const observability = wire(sqlitePort);
  const operation = 'checkout.save';
  const incidentId = 'ERR-0123-4567-89AB-CDEF';
  const reporter = createErrorReporter({
    observability,
    ids: createSequenceIds({ ids: [incidentId] }),
    clock: createFixedClock({ iso: '2026-02-21T12:00:00.000Z' }),
    logger: createRecordingLogger().logger,
    catalog: createErrorCatalog({ sentences: [], scopes: [] }),
    versions: { app: 'test', jini: 'test' },
  });
  const tracker = observability.trackOperation({ name: operation });
  const { traceId, spanId } = tracker.traceIds!()!;
  const { errorId } = reporter.record({ error: new Error('write failed'), step: 'Save checkout', operation, tracker });
  await store.flush({});

  expect(errorId).toBe(incidentId);
  expect(await db.query({ sql: 'SELECT error_id, trace_id, span_id FROM errors' })).toEqual([
    { error_id: errorId, trace_id: traceId, span_id: spanId },
  ]);
  expect(await db.query({ sql: 'SELECT trace_id, span_id FROM spans' })).toEqual([{ trace_id: traceId, span_id: spanId }]);
}

describe('SQLite ErrorReporter wiring', () => {
  it('stores the reporter incident ID with its SQLite operation trace and span', async () => {
    await expectLinkedReporterIncident(sqlitePort => sqlitePort);
  });

  it('stores the same incident and trace link through observability fan-out', async () => {
    const reportError = vi.fn(() => true);
    const secondary: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError };
    await expectLinkedReporterIncident(sqlitePort => combineObservabilityPorts({ ports: [sqlitePort, secondary] }));
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});

it('migrates a version-one trace and reads explicit wrapper and bridge identities', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  await db.exec({ sql: V1_SCHEMA + `
    INSERT INTO tool_calls (app, scenario, "commit", trace_id, tool_call_id, turn_id, name, started_at)
      VALUES ('jini', 'checkout', 'abc123', 't1', 'legacy', 'turn1', 'read_page', 1);
  ` });
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  store.recordAiTrace({ event: runStarted({}) });
  const tool = { kind: 'tool_call', traceId: 't1', turnId: 'turn1', name: 'read_page', input: null, output: null,
    isError: false, errorClass: null, startedAt: 2, endedAt: 3 } as const;
  store.recordAiTrace({ event: { ...tool, toolCallId: 'bridge', bridgeToolUseId: 'delegated-1' } });
  store.recordAiTrace({ event: { ...tool, toolCallId: 'wrapper', delegatedToolUseId: 'delegated-1', startedAt: 3 } });
  await store.flush({});
  const timeline = await readTraceTimeline({ db, by: { traceId: 't1' } });
  expect(timeline.events).toMatchObject([
    { tool_call_id: 'legacy', bridge_tool_use_id: null, delegated_tool_use_id: null },
    { tool_call_id: 'bridge', bridge_tool_use_id: 'delegated-1', delegated_tool_use_id: null },
    { tool_call_id: 'wrapper', bridge_tool_use_id: null, delegated_tool_use_id: 'delegated-1' },
  ]);
});
