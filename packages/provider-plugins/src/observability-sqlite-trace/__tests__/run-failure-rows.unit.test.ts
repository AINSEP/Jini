import { describe, expect, it } from 'vitest';
import { createAiTraceRecorder, createFanOutAiTraceSink, type AiTraceEvent } from '@jini-ai/core/contracts/ai-trace';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'checkout', commit: 'one' };
const id = 'ERR-1a2b-3c4d-5e6f-7a8b';

function setup() {
  const database = openTestTraceDatabase();
  const store = createSqliteTraceStore({ tags, open: () => database.db, path: ':memory:' });
  const recorder = createAiTraceRecorder({ sink: createSqliteAiTraceSink({ store }), runId: 'run', agentId: 'agent' });
  recorder.start({});
  const incident = (traceId?: string) => store.recordError({
    errorId: id, operation: 'assistant-host.start', message: 'gateway refused', stack: 'Error: gateway refused',
    traceId, occurredAt: 5, origin: 'server', thrown: new TypeError('gateway refused'),
  });
  const rows = async () => {
    await store.flush({});
    return {
      errors: await database.db.query({ sql: 'SELECT error_id, operation, trace_id, message, stack, synthetic, attributes FROM errors ORDER BY error_id' }),
      facts: await database.db.query({ sql: 'SELECT error_id, type, synthetic FROM error_facts ORDER BY error_id' }),
    };
  };
  return { database, store, recorder, incident, rows };
}

function failWithIncident(recorder: ReturnType<typeof setup>['recorder']): void {
  recorder.observe({ type: 'error', message: 'agent stopped', requestId: id, code: 'E_START' });
  recorder.finish({ outcome: 'failed' });
}

describe('a failed run as an error row', () => {
  it.each(['incident first', 'run first'])('is one row with the incident, %s', async order => {
    const { database, recorder, incident, rows } = setup();
    using _database = database;
    if (order === 'incident first') incident('request');
    failWithIncident(recorder);
    if (order === 'run first') incident('request');
    const { errors, facts } = await rows();
    expect(errors).toMatchObject([{ error_id: id, operation: 'assistant-host.start', trace_id: 'run',
      message: 'gateway refused', stack: 'Error: gateway refused', synthetic: 0 }]);
    expect(JSON.parse(String(errors[0]?.['attributes']))).toMatchObject({ 'incident.trace_id': 'request' });
    expect(facts).toEqual([{ error_id: id, type: 'TypeError', synthetic: 0 }]);
  });

  it('takes the run trace when the incident had none', async () => {
    const { database, recorder, incident, rows } = setup();
    using _database = database;
    incident();
    failWithIncident(recorder);
    const { errors } = await rows();
    expect(errors).toMatchObject([{ error_id: id, trace_id: 'run' }]);
    expect(JSON.parse(String(errors[0]?.['attributes']))).toEqual({});
  });

  it('keeps a run without an incident id in one row of its own, also when delivered twice', async () => {
    const { database, store, rows } = setup();
    using _database = database;
    const finished: AiTraceEvent = { kind: 'run_finished', traceId: 'run', at: 3, outcome: 'failed',
      error: { message: 'run_error', code: 'E_STREAM' },
      totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } };
    store.recordAiTrace({ event: finished });
    store.recordAiTrace({ event: finished });
    const { errors, facts } = await rows();
    expect(errors).toMatchObject([{ error_id: 'run.failure:run', operation: 'run.failure', message: 'E_STREAM', synthetic: 0 }]);
    expect(facts).toEqual([{ error_id: 'run.failure:run', type: 'RunFailure', synthetic: 0 }]);
  });

  it('does not give a later failure the id of an error the run recovered from', async () => {
    const { database, recorder, incident, rows } = setup();
    using _database = database;
    recorder.observe({ type: 'error', message: 'first try failed', requestId: id });
    incident();
    recorder.observe({ type: 'text_delta', delta: 'working again' });
    recorder.finish({ outcome: 'failed' }, { failure: { code: 'AGENT_EXIT_1', exitCode: 1 } });
    const { errors } = await rows();
    expect(errors).toMatchObject([
      { error_id: id, message: 'gateway refused' },
      { error_id: 'run.failure:run', synthetic: 0 },
    ]);
  });
});

it('gives a narrower destination a label for output that full capture keeps', async () => {
  const full: AiTraceEvent[] = [];
  const narrow: AiTraceEvent[] = [];
  const sink = createFanOutAiTraceSink({ sinks: [
    { capture: 'full', record: event => { full.push(event); } },
    { capture: 'off', keepsErrorText: true, record: event => { narrow.push(event); } },
  ] });
  const recorder = createAiTraceRecorder({ sink, runId: 'run', agentId: 'agent' });
  recorder.start({});
  recorder.observe({ type: 'error', message: 'quoted reply text', messageIsOutput: true });
  recorder.finish({ outcome: 'failed' }, { failure: { code: 'E', vendorMessage: 'quoted reply text', stderrTail: 'process text' } });
  expect(JSON.stringify(full)).toContain('quoted reply text');
  expect(JSON.stringify(narrow)).not.toContain('quoted reply text');
  expect(JSON.stringify(narrow)).not.toContain('process text');
});

it('saves output marked text as its label below full capture when events reach the store directly', async () => {
  const database = openTestTraceDatabase();
  using _database = database;
  const store = createSqliteTraceStore({ tags, capture: 'metadata', open: () => database.db, path: ':memory:' });
  const sink = createSqliteAiTraceSink({ store });
  sink.record({ kind: 'model_turn', traceId: 'run', turnId: 'turn', index: 0, startedAt: 1, endedAt: 2, model: null,
    input: null, output: null, reasoning: null, usage: null, costUsd: null, costSource: null, ttftMs: null,
    stopReason: null, error: 'orchard-marker', errorIsOutput: true });
  sink.record({ kind: 'run_finished', traceId: 'run', at: 3, outcome: 'failed',
    error: { message: 'orchard-marker', code: 'E_STREAM', messageIsOutput: true },
    totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } });
  await store.flush({});
  expect(await database.db.query({ sql: 'SELECT error_message FROM turns' })).toEqual([{ error_message: 'model_error' }]);
  expect(await database.db.query({ sql: 'SELECT error_message FROM runs' })).toEqual([{ error_message: 'run_error' }]);
});
