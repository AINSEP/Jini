import { describe, expect, it } from 'vitest';
import { createAiTraceRecorder } from '@jini-ai/core/contracts/ai-trace';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { readTraceTimeline } from '../reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'checkout', commit: 'one' };

describe('SQLite run evidence', () => {
  it('fills a missing model on the first reporting turn, before finish, within the exact scope', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
    const recorder = createAiTraceRecorder({ sink: createSqliteAiTraceSink({ store }), runId: 'run', agentId: 'agent' });
    recorder.start({});
    await store.flush({});
    await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id)
      VALUES ('test', 'checkout', 'other', 'run'), ('test', 'checkout', 'one', 'unrelated')` });
    for (const model of ['  ', 'first', 'second']) {
      recorder.observe({ type: 'status', label: 'requesting', model });
      recorder.observe({ type: 'text_delta', delta: 'reply' });
    }
    await store.flush({});
    expect(await db.query({ sql: 'SELECT model FROM runs WHERE ended_at IS NULL ORDER BY "commit", trace_id' }))
      .toEqual([{ model: 'first' }, { model: null }, { model: null }]);
    recorder.finish({ outcome: 'succeeded' });
    await store.flush({});
    expect(await db.query({ sql: 'SELECT model FROM turns ORDER BY turn_index' }))
      .toEqual([{ model: null }, { model: 'first' }, { model: 'second' }]);
    expect(await db.query({ sql: 'SELECT model FROM runs WHERE run_id = ?', params: ['run'] })).toEqual([{ model: 'first' }]);
  });

  it('keeps one incident on replay and leaves correlated errors with the bridge', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
    const failed = { kind: 'tool_call', traceId: 'run', turnId: 'turn', toolCallId: 'failed',
      name: 'lookup', input: null, output: null, isError: true, errorClass: 'timeout', startedAt: 1, endedAt: 2 } as const;
    store.recordAiTrace({ event: failed });
    store.recordAiTrace({ event: failed });
    store.recordAiTrace({ event: { ...failed, toolCallId: 'bridge', bridgeToolUseId: 'bridge' } });
    store.recordAiTrace({ event: { ...failed, toolCallId: 'echo', delegatedToolUseId: 'bridge' } });
    await store.flush({});
    expect(await db.query({ sql: 'SELECT operation, code FROM errors' })).toEqual([{ operation: 'tool.failure', code: 'timeout' }]);
  });

  it('retains a supplied model and reports failed tool attempts independently of lifecycle success', async () => {
    using database = openTestTraceDatabase();
    const { db } = database;
    const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:', capture: 'off' });
    const recorder = createAiTraceRecorder({ sink: createSqliteAiTraceSink({ store }), runId: 'run', agentId: 'agent' }, { model: 'launch' });
    recorder.start({});
    recorder.observe({ type: 'status', label: 'requesting', model: 'changed' });
    recorder.observe({ type: 'tool_use', name: 'read', id: 'call' });
    recorder.observe({ type: 'tool_result', toolUseId: 'call', isError: true, content: 'private output', errorMessage: 'ENOENT: no such file',
      childThreads: [{ threadId: 'child-1', status: 'errored' }] });
    recorder.observe({ type: 'tool_use', name: 'read', id: 'good' });
    recorder.observe({ type: 'tool_result', toolUseId: 'good', isError: false, content: 'private' });
    recorder.finish({ outcome: 'succeeded' });
    await store.flush({});
    const timeline = await readTraceTimeline({ db, by: { runId: 'run' } });
    expect(timeline.run).toMatchObject([{ model: 'launch', outcome: 'succeeded', summary: 'succeeded_with_tool_errors', tool_errors: 1 }]);
    expect(timeline.events.find(event => event.kind === 'tool_call' && event.is_error === 1))
      .toMatchObject({ child_threads_json: JSON.stringify([{ threadId: 'child-1', status: 'errored' }]) });
    expect(timeline.events.filter(event => event.kind === 'error')).toMatchObject([
      { operation: 'tool.failure', message: 'ENOENT: no such file' },
    ]);
    expect(JSON.stringify(timeline)).not.toContain('private');
    // A failed call's error message is kept; its output and a successful result are not.
    expect(await db.query({ sql: 'SELECT output_text FROM tool_calls ORDER BY is_error DESC' }))
      .toEqual([{ output_text: 'ENOENT: no such file' }, { output_text: null }]);
  });
});

it.each(['full', 'metadata', 'off'] as const)('writes one correlated failure incident under %s capture', async capture => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:', capture, exactSecrets: ['secret-value'] });
  const recorder = createAiTraceRecorder({ sink: createSqliteAiTraceSink({ store }), runId: 'run', agentId: 'agent' });
  recorder.start({});
  recorder.finish({ outcome: 'failed' }, { failure: { code: 'DENIED', status: 403, vendorMessage: 'Refused secret-value',
    stderrTail: 'stderr from process', exitCode: 17 } });
  await store.flush({});
  const timeline = await readTraceTimeline({ db, by: { runId: 'run' } });
  const errors = timeline.events.filter(event => event.kind === 'error');
  expect(JSON.stringify(timeline)).not.toContain('secret-value');
  // The run keeps what failed, masked, at every capture level.
  expect(await db.query({ sql: 'SELECT error_message FROM runs' }))
    .toEqual([{ error_message: 'Refused [REDACTED:exact_secret]' }]);
  // A failed run is listed as an error at every capture level; process output needs full capture.
  expect(errors).toHaveLength(1);
  expect(errors[0]?.operation).toBe('run.failure');
  expect(JSON.parse(String(errors[0]?.attributes))).toEqual({ code: 'DENIED', runId: 'run', status: 403,
    vendorMessage: 'Refused [REDACTED:exact_secret]', exitCode: 17,
    ...(capture === 'full' && { stderrTail: 'stderr from process' }) });
  if (capture !== 'full') expect(JSON.stringify(timeline)).not.toContain('stderr from process');
});

it('persists child diagnostics only for destinations that keep error text', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:', capture: 'off' });
  const { createFanOutAiTraceSink, createRecordingAiTraceSink } = await import('@jini-ai/core/contracts/ai-trace');
  const metadata = createRecordingAiTraceSink();
  const sink = createFanOutAiTraceSink({ sinks: [metadata, createSqliteAiTraceSink({ store })] });
  const recorder = createAiTraceRecorder({ sink, runId: 'run', agentId: 'agent' });
  recorder.start({});
  recorder.observe({ type: 'tool_use', name: 'wait', id: 'call' });
  recorder.observe({ type: 'tool_result', toolUseId: 'call', content: '', isError: true,
    childThreads: [{ threadId: 'one', status: 'errored', nativeEventType: 'item.completed', nativeEventText: 'child failed' }] });
  recorder.finish({ outcome: 'failed' });
  await store.flush({});
  const [row] = await db.query({ sql: 'SELECT child_threads_json FROM tool_calls' });
  expect(JSON.parse(String(row?.child_threads_json))).toEqual([
    { threadId: 'one', status: 'errored', nativeEventType: 'item.completed', nativeEventText: 'child failed' },
  ]);
  expect(JSON.stringify(metadata.events)).not.toContain('child failed');
});

it('persists both failed attempts and the real terminal error', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ tags, open: () => db, path: ':memory:' });
  const recorder = createAiTraceRecorder({ sink: createSqliteAiTraceSink({ store }), runId: 'run', agentId: 'agent' });
  recorder.start({});
  recorder.observe({ type: 'error', message: 'first', failure: { code: 'FIRST' } });
  recorder.observe({ type: 'text_delta', delta: 'working' });
  recorder.observe({ type: 'error', message: 'last', failure: { code: 'LAST' } });
  recorder.finish({ outcome: 'failed' });
  await store.flush({});
  expect(await db.query({ sql: 'SELECT error_code FROM runs' })).toEqual([{ error_code: 'LAST' }]);
  const rows = await db.query({ sql: "SELECT attributes FROM spans WHERE name = 'provider.attempt' ORDER BY rowid" });
  await store.close({});
  expect(rows.map(row => JSON.parse(String(row.attributes)))).toEqual([
    { attempt: 1, code: 'FIRST', recovered: 1 }, { attempt: 2, code: 'LAST', recovered: 0 },
  ]);
});
