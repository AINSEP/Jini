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
import { combineObservabilityPorts } from '@jini-ai/diagnostics/observability';
import { openTestTraceDatabase } from './trace-database.js';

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
    expect(fake.version()).toBe(1);
    expect(fake.statements.some(entry => entry.sql.includes('CREATE TABLE IF NOT EXISTS runs'))).toBe(true);
    store.recordAiTrace({ event: { kind: 'run_finished', traceId: 't1', at: 2, outcome: 'succeeded', error: null, totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } });
    await store.flush({});
    expect(open).toHaveBeenCalledTimes(1);
    await store.close({});
    await store.close({});
    expect(fake.closed()).toBe(1);
  });

  it('writes each event into its own table with the tag columns', async () => {
    const fake = recordingDatabase({});
    const store = createSqliteTraceStore({ open: openOf(fake), path: 'trace.sqlite', tags });
    store.recordAiTrace({ event: runStarted({}) });
    store.recordAiTrace({ event: { kind: 'model_turn', traceId: 't1', turnId: 'turn1', index: 0, startedAt: 1, endedAt: 2, model: 'm', input: null, output: null, reasoning: null, usage: null, costUsd: null, costSource: null, ttftMs: null, stopReason: null, error: null } });
    store.recordAiTrace({ event: { kind: 'tool_call', traceId: 't1', toolCallId: 'call1', turnId: 'turn1', name: 'read_page', input: null, output: null, isError: false, errorClass: null, startedAt: 1, endedAt: 2 } });
    await store.flush({});
    const runs = fake.writes().find(entry => entry.sql.includes('INSERT INTO "runs"'));
    const turns = fake.writes().find(entry => entry.sql.includes('INSERT INTO "turns"'));
    const tools = fake.writes().find(entry => entry.sql.includes('INSERT INTO "tool_calls"'));
    expect(runs?.params).toEqual(expect.arrayContaining(['jini', 'checkout', 'abc123']));
    expect(turns?.sql).toContain('ON CONFLICT');
    expect(tools?.params).toEqual(expect.arrayContaining(['read_page']));
  });

  it('redacts secrets before storing text', async () => {
    const secret = 'sk-test-abcdefghijklmnopqrstuvwxyz';
    const fake = recordingDatabase({});
    const store = createSqliteTraceStore({ open: openOf(fake), path: 'trace.sqlite', tags });
    store.recordAiTrace({ event: runStarted({ input: { chars: secret.length, text: `key ${secret}` } }) });
    await store.flush({});
    const written = JSON.stringify(fake.writes());
    expect(written).not.toContain(secret);
    expect(written).toContain('[REDACTED:');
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
    const fake = recordingDatabase({});
    const store = createSqliteTraceStore({ open: openOf(fake), path: 'trace.sqlite', tags, capture });
    store.recordAiTrace({ event: runStarted({ input: { chars: 17, text: 'private user text' } }) });
    await store.close({});
    expect(fake.writes()[0]?.params.slice(10, 12)).toEqual([chars, null]);
  });

  it('closes an incompatible connection and retries opening on the next write', async () => {
    const incompatible = recordingDatabase({ initialVersion: 2 });
    const working = recordingDatabase({});
    const open = openOf(working).mockResolvedValueOnce(incompatible.db);
    const onFailure = vi.fn();
    const store = createSqliteTraceStore({ open, path: 'trace.sqlite', tags }, { onFailure });
    store.recordAiTrace({ event: runStarted({}) });
    await store.flush({});
    expect(incompatible.closed()).toBe(1);
    expect(incompatible.version()).toBe(2);
    expect(incompatible.writes()).toHaveLength(0);
    expect(onFailure).toHaveBeenCalledTimes(1);

    store.recordAiTrace({ event: runStarted({ runId: 'r2' }) });
    const closing = store.close({});
    store.recordAiTrace({ event: runStarted({ runId: 'r3' }) });
    await closing;
    expect(open).toHaveBeenCalledTimes(2);
    expect(working.writes()).toHaveLength(1);
    expect(working.writes()[0]?.params).toContain('r2');
    expect(working.closed()).toBe(1);
  });
});

describe('sqlite trace observability port', () => {
  it('records one span per signal and errors under their own table', async () => {
    const fake = recordingDatabase({});
    const store = createSqliteTraceStore({ open: openOf(fake), path: 'trace.sqlite', tags });
    let next = 0;
    const port = createSqliteTraceObservabilityPort({ store }, { now: () => 1000, mintId: ({ bytes }) => (++next).toString(16).padStart(bytes * 2, '0') });
    port.trackRequest({ method: 'GET', path: '/api/thing' }).end({ statusCode: 200, routePattern: '/api/thing' });
    port.trackDbQuery({ system: 'sqlite' }).end({ operation: 'select', table: 'posts' });
    port.trackOperation({ name: 'tool.call' }).end({ outcome: 'completed', failed: false });
    port.reportError({ error: new Error('boom'), context: { operation: 'tool.call' } });
    await store.flush({});
    const spans = fake.writes().filter(entry => entry.sql.startsWith('INSERT INTO "spans"'));
    expect(spans).toHaveLength(3);
    expect(spans[0]?.params).toEqual(expect.arrayContaining(['http.request', 'GET /api/thing']));
    expect(spans[1]?.params).toEqual(expect.arrayContaining(['db.query']));
    const errors = fake.writes().filter(entry => entry.sql.startsWith('INSERT INTO "errors"'));
    expect(errors[0]?.params).toEqual(expect.arrayContaining(['tool.call', 'boom']));
    expect(port.supportsMetric).toBe(false);
  });

  it('preserves span attributes and links nested work to the active span', async () => {
    const fake = recordingDatabase({});
    const store = createSqliteTraceStore({ open: openOf(fake), path: 'trace.sqlite', tags });
    let next = 0;
    const port = createSqliteTraceObservabilityPort({ store }, { now: () => 1000, mintId: ({ bytes }) => (++next).toString(16).padStart(bytes * 2, '0') });
    const parent = port.trackOperation({ name: 'workspace.read', attributes: { 'workspace.id': 'one' } });
    const child = parent.run(() => port.trackOperation({ name: 'document.read' }));
    const parentSpanId = parent.traceIds?.()?.spanId;
    expect(parentSpanId).toBe('0000000000000002');
    expect(child.traceIds?.()?.traceId).toBe(parent.traceIds?.()?.traceId);
    parent.end({ outcome: 'completed', failed: false, attributes: { 'document.count': 1 } });
    await store.close({});

    const spans = fake.writes().filter(entry => entry.sql.startsWith('INSERT INTO "spans"'));
    expect(spans[1]?.params[5]).toBe(parentSpanId);
    const finish = fake.writes().find(entry => entry.sql.startsWith('UPDATE "spans"'));
    expect(finish?.params).toContain('{"workspace.id":"one","document.count":1}');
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

it.each(['full', 'metadata', 'off'] as const)('fills missing run fields from turn zero under %s capture', async capture => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags, capture, exactSecrets: ['private-key'] });
  store.recordAiTrace({ event: runStarted({ model: null }) });
  for (const index of [0, 1]) store.recordAiTrace({ event: { kind: 'model_turn', traceId: 't1', turnId: 'turn' + index, index,
    startedAt: 1, endedAt: 2, model: 'model' + index, input: { chars: 15, text: 'ask private-key' }, output: null,
    reasoning: null, usage: null, costUsd: null, costSource: null, ttftMs: null, stopReason: null, error: null } });
  await store.flush({});
  const rows = await db.query({ sql: 'SELECT model,input_text,input_chars FROM runs' });
  expect(rows).toEqual([{ model: 'model0', input_text: capture === 'full' ? expect.stringContaining('ask ') : null, input_chars: capture === 'off' ? null : 15 }]);
  expect(JSON.stringify(rows)).not.toContain('private-key');
});

it('stores approval decisions and attachment acceptance in the trace without content', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  store.recordAiTrace({ event: { kind: 'run_activity', traceId: 't1', eventId: '1', at: 20, label: 'confirmation_decision', decision: 'once', toolUseId: 'tool1', actor: 'user', cardId: 'card1' } });
  store.recordAiTrace({ event: { kind: 'run_activity', traceId: 't1', eventId: '2', at: 21, label: 'attachment_accepted', count: 1 } });
  await store.flush({});
  expect(await db.query({ sql: 'SELECT * FROM run_activity ORDER BY occurred_at' })).toMatchObject([
    { label: 'confirmation_decision', tool_call_id: 'tool1', card_id: 'card1', actor: 'user', decision: 'once', occurred_at: 20 },
    { label: 'attachment_accepted', attachment_count: 1 },
  ]);
});

it('keeps the successful run enum and stores its tool error count', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  store.recordAiTrace({ event: runStarted({}) });
  store.recordAiTrace({ event: { kind: 'run_finished', traceId: 't1', at: 2, outcome: 'succeeded', error: null, totals: { turns: 1, toolCalls: 5, toolErrors: 4, inputTokens: null, outputTokens: null, costUsd: null } } });
  await store.flush({});
  expect(await db.query({ sql: 'SELECT tool_errors,outcome FROM runs' })).toEqual([{ tool_errors: 4, outcome: 'succeeded' }]);
});
