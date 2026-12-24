import { assert, expect, it, vi } from 'vitest';
import { createAiTraceRecorder } from '@jini-ai/core/contracts/ai-trace';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { readTraceMemory, readTraceTimeline } from '../reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'identifiers', commit: 'one' };
const runId = 'fixture-sensitive-alpha';
const toolId = 'fixture-sensitive-beta';
const traceIds = { traceId: runId, runId, turnId: `${runId}:turn:0` };
const sample = { ts: 20, role: 'daemon', pid: 1, rss: 100 } as const;
const parentTrace = { traceId: 'fixture-parent', spanId: toolId };

function writeAiEvidence(store: ReturnType<typeof createSqliteTraceStore>) {
  const sink = createSqliteAiTraceSink({ store });
  const recorder = createAiTraceRecorder({ sink, runId, agentId: 'agent' }, { parentTrace, now: () => 10 });
  recorder.observe({ type: 'tool_use', id: toolId, name: 'read' });
  recorder.observe({ type: 'tool_result', toolUseId: toolId, content: 'done' });
  recorder.finish({ outcome: 'succeeded' });
  sink.recordPayload?.({ traceId: traceIds.traceId, turnId: traceIds.turnId, rawFrames: 2 });
}

function writeOperationalEvidence(store: ReturnType<typeof createSqliteTraceStore>) {
  const port = createSqliteTraceObservabilityPort({ store });
  store.recordSpan({ ...parentTrace, parentSpanId: null, kind: 'operation', name: 'parent', startedAt: 5 });
  store.finishSpan({ spanId: parentTrace.spanId, endedAt: 30, outcome: 'ok', failed: false });
  store.recordResourceSample({ ...sample, ...traceIds });
  port.recordBudget({ budget: 'event_log.run', runId, originalBytes: 200, keptBytes: 100 });
  port.recordGuardIncident({ errorId: toolId, ...parentTrace, holders: {}, samples: [{ ...sample, ...traceIds }],
    code: 'rss_guard_restart', message: 'Synthetic guard incident.' });
}

async function expectNoCanaries(db: ReturnType<typeof openTestTraceDatabase>['db'], evidence: unknown) {
  const serialized = [JSON.stringify(evidence)];
  for (const table of ['runs', 'turns', 'tool_calls', 'resource_samples', 'spans', 'errors']) {
    serialized.push(JSON.stringify(await db.query({ sql: `SELECT * FROM ${table}` })));
  }
  for (const canary of [runId, toolId]) expect(serialized.join('\n')).not.toContain(canary);
}

function expectCorrelatedEvidence({ memory, timeline }: {
  memory: Awaited<ReturnType<typeof readTraceMemory>>;
  timeline: Awaited<ReturnType<typeof readTraceTimeline>>;
}) {
  const [run] = memory.run;
  const [turn] = memory.turns;
  const parent = timeline.events.find(event => event.kind === 'span' && event.name === 'parent');
  assert(run);
  assert(turn);
  assert(parent);
  expect(timeline.run).toMatchObject([{ outcome: 'succeeded', parent_span_id: parent.span_id, parent_trace_id: parent.trace_id }]);
  expect(parent).toMatchObject({ ended_at: 30 });
  expect(memory.turns).toMatchObject([{ trace_id: run.trace_id, raw_frames: 2 }]);
  expect(memory.toolCalls).toMatchObject([{ trace_id: run.trace_id, turn_id: turn.turn_id, name: 'read' }]);
  expect(memory.samples).toEqual(expect.arrayContaining([
    expect.objectContaining({ ts: 20, trace_id: run.trace_id, run_id: run.run_id, turn_id: turn.turn_id }),
    expect.objectContaining({ ts: 10, trace_id: run.trace_id, run_id: run.run_id, turn_id: turn.turn_id }),
  ]));
  expect(memory.budgets).toMatchObject([{ name: 'budget.event_log.run' }]);
  expect(memory.errors).toMatchObject([{ error_id: parent.span_id, trace_id: parent.trace_id }]);
  expect(timeline.events.find(event => event.kind === 'error')).toMatchObject({ span_id: parent.span_id });
  expect(new Set([run.trace_id, turn.turn_id, parent.span_id]).size).toBe(3);
  expect(JSON.parse(String(memory.errors[0]?.details)).samples).toMatchObject([
    { traceId: run.trace_id, runId: run.run_id, turnId: turn.turn_id },
  ]);
}

it('preserves trace joins while pseudonymizing sensitive identifiers in stored and exported evidence', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const settings = { path: ':memory:', tags, open: () => db, exactSecrets: [runId, toolId] };
  const ai = createSqliteTraceStore(settings, { resourceSampling: {
    role: 'daemon', pid: 2, now: () => 10, readMemory: () => ({ rss: 50 }),
  } });
  const operational = createSqliteTraceStore(settings);
  writeAiEvidence(ai);
  writeOperationalEvidence(operational);
  await ai.flush({});
  await operational.flush({});
  const [run] = await db.query({ sql: 'SELECT trace_id FROM runs' });
  assert(run);
  const by = { traceId: String(run.trace_id) };
  const memory = await readTraceMemory({ db, by });
  const timeline = await readTraceTimeline({ db, by });
  await expectNoCanaries(db, { memory, timeline });
  expectCorrelatedEvidence({ memory, timeline });
  await ai.close({});
  await operational.close({});
});

it.each(['', 'bad\nvalue', 'x'.repeat(4097)])('reports an invalid resource identity without discarding adjacent readings (%#)', async traceId => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const onFailure = vi.fn();
  const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' }, { onFailure });
  store.recordResourceSample({ ...sample, traceId: 'valid-before' });
  store.recordResourceSample({ ...sample, traceId, ts: 21 });
  store.recordResourceSample({ ...sample, traceId: 'valid-after', ts: 22 });
  await store.flush({});
  expect(onFailure).toHaveBeenCalledExactlyOnceWith({ error: expect.objectContaining({
    code: 'sqlite_trace_invalid_identifier', message: 'SQLite trace identifier traceId must be a non-empty opaque identifier of at most 4096 characters.',
  }) });
  expect(await db.query({ sql: 'SELECT trace_id, ts FROM resource_samples ORDER BY ts' }))
    .toEqual([{ ts: 20, trace_id: 'valid-before' }, { ts: 22, trace_id: 'valid-after' }]);
  await store.close({});
});

const invalidId = 'bad id';
const writesWithInvalidIds: Readonly<Record<string, (store: ReturnType<typeof createSqliteTraceStore>) => void>> = {
  error: store => { store.recordError({ errorId: invalidId, operation: 'work', message: 'Failed', occurredAt: 10 }); },
  span: store => store.recordSpan({ spanId: invalidId, traceId: 'trace', parentSpanId: null, kind: 'operation', name: 'work', startedAt: 10 }),
  'AI event': store => store.recordAiTrace({ event: { kind: 'run_started', traceId: invalidId, runId: 'run', at: 10,
    agentId: 'agent', sessionId: null, provider: null, model: null, input: null, tags: [] } }),
};

it.each(Object.entries(writesWithInvalidIds))('counts a rejected %s identifier as one lost write', async (_kind, record) => {
  using database = openTestTraceDatabase();
  const onFailure = vi.fn();
  const store = createSqliteTraceStore({ tags, open: () => database.db, path: ':memory:' }, { onFailure });
  record(store);
  expect(store.droppedWrites({})).toBe(1);
  expect(onFailure).toHaveBeenCalledExactlyOnceWith({ error: expect.objectContaining({ code: 'sqlite_trace_invalid_identifier' }) });
  await store.close({});
});

it('drops private span attributes without rejecting the record or losing measurements', async () => {
  using database = openTestTraceDatabase();
  const store = createSqliteTraceStore({ tags, open: () => database.db, path: ':memory:' });
  const attributes = { sessionId: 'session-fixture', rawPrompt: 'private', 'total.usd': 25,
    'gen_ai.usage.output_tokens': 4, 'db.query_time_ms': 2, 'server.address': 'collector.example', label: 'many words' };
  store.recordSpan({ spanId: 'span', traceId: 'trace', parentSpanId: null, kind: 'operation',
    name: 'work', startedAt: 1, attributes });
  await store.flush({});
  const [row] = await database.db.query({ sql: 'SELECT attributes FROM spans' });
  expect(JSON.parse(String(row?.attributes))).toEqual({
    sessionId: expect.stringMatching(/^~[A-Za-z0-9_-]{43}$/),
    'gen_ai.usage.output_tokens': 4, 'db.query_time_ms': 2, 'server.address': 'collector.example',
  });
  expect(store.droppedWrites({})).toBe(0);
  await store.close({});
});
