import { DatabaseSync } from 'node:sqlite';
import { createClaudeStreamHandler, createJsonEventStreamHandler } from '@jini-ai/agent-runtime';
import { createFanOutAiTraceSink, createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createSqliteTraceProvider } from '@jini-ai/provider-plugins/observability-sqlite-trace/server';
import { describe, expect, it } from 'vitest';
import { translateAgentRuntimeEvent } from '../agent-executor/event-translation.js';
import { withAiTracing } from '../ai-trace-lifecycle.js';
import { createInMemoryEventLog } from '../event-log.js';
import { createRunLifecycle } from '../run-lifecycle.js';

/** Plain words with nothing a redactor would mask, so only "never saved" keeps it out. */
const MARKER = 'the quarterly orchard report lists seventeen ripe pears';

interface TraceDatabase {
  exec(input: { readonly sql: string }): void;
  run(input: { readonly sql: string; readonly params?: readonly (string | number | null)[] }): number;
  query(input: { readonly sql: string; readonly params?: readonly (string | number | null)[] }): unknown[];
  transaction<T>(input: { readonly work: () => T | Promise<T> }): Promise<T>;
  close(): void;
}

function openTestTraceDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  const db: TraceDatabase = {
    exec: ({ sql }) => { sqlite.exec(sql); },
    run: ({ sql, params = [] }) => Number(sqlite.prepare(sql).run(...params).changes),
    query: ({ sql, params = [] }) => sqlite.prepare(sql).all(...params),
    async transaction({ work }) {
      sqlite.exec('BEGIN');
      try {
        const result = await work();
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => {},
  };
  return { db, [Symbol.dispose]: () => { sqlite.close(); } };
}

/** What the parser hands the daemon for these CLI frames. */
function parsed(agent: 'codex' | 'claude', frames: readonly unknown[]): unknown[] {
  const events: unknown[] = [];
  const onEvent = (event: unknown) => { events.push(event); };
  const handler = agent === 'codex' ? createJsonEventStreamHandler({ kind: 'codex', onEvent }) : createClaudeStreamHandler({ onEvent });
  for (const frame of frames) handler.feed({ chunk: `${JSON.stringify(frame)}\n` });
  handler.flush();
  return events;
}

/** Runs one failed agent run with nothing captured and error text on; returns all that was kept. */
async function failedRun(db: TraceDatabase, events: readonly unknown[], { stderr }: { stderr?: string } = {}) {
  const settings = { app: 'test', scenario: 'failed-output', commit: 'one', path: ':memory:', capture: 'off', errorText: 'redacted' };
  const trace = createSqliteTraceProvider(settings, { open: () => db });
  // The recording sink sees what an exporter would be given.
  const recorded = { ...createRecordingAiTraceSink(), keepsErrorText: true };
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}, { terminalRetentionMs: null, maxRuns: null }) }, { slowRunThresholdMs: null });
  const traced = withAiTracing({ lifecycle, sink: createFanOutAiTraceSink({ sinks: [trace.port, recorded] }) }, { capture: 'off' });
  const { run } = await traced.start({ contextRef: 'chat' });
  for (const rawEvent of events) {
    const event = translateAgentRuntimeEvent({ rawEvent });
    if (event.kind === 'agent') await traced.emit({ runId: run.id, input: { event: 'agent', data: event.payload } });
    if (event.kind === 'error') await traced.emit({ runId: run.id, input: { event: 'error', data: event.payload } });
  }
  if (stderr !== undefined) await traced.emit({ runId: run.id, input: { event: 'stderr', data: { chunk: stderr } } });
  await traced.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: false });
  await trace.dispose({});
  const tables = db.query({ sql: "SELECT name FROM sqlite_master WHERE type = 'table'" }) as { name: string }[];
  const saved = tables.map(({ name }) => db.query({ sql: `SELECT * FROM "${name}"` }));
  return { saved: JSON.stringify(saved), exported: JSON.stringify(recorded.events), db };
}

const codexFailures = [
  { type: 'item.completed', item: { id: 'shell', type: 'command_execution', command: 'run-report', aggregated_output: MARKER, exit_code: 1, status: 'failed' } },
  { type: 'item.completed', item: { id: 'mcp', type: 'mcp_tool_call', server: 'docs', tool: 'read', status: 'failed', result: { content: [{ type: 'text', text: MARKER }], structured_content: { note: MARKER } } } },
];
const claudeToolError = [
  { type: 'assistant', message: { id: 'message', content: [{ type: 'tool_use', id: 'read', name: 'Read', input: {} }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', is_error: true, content: MARKER }] } },
];
const claudeRepeatedReply = [
  { type: 'assistant', message: { id: 'message', content: [{ type: 'text', text: MARKER }] } },
  { type: 'result', subtype: 'error_during_execution', is_error: true, result: MARKER, usage: {} },
];

it('closes a persisted AI trace when a daemon restart interrupts the run', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const options = { app: 'test', scenario: 'restart', commit: 'one', path: ':memory:', errorText: 'redacted' } as const;
  const firstTrace = createSqliteTraceProvider(options, { open: () => db });
  const eventLog = createInMemoryEventLog({});
  const first = withAiTracing({ lifecycle: createRunLifecycle({ eventLog }), sink: firstTrace.port });
  await first.start({ contextRef: 'conversation' });
  await firstTrace.port.flush?.();
  expect(db.query({ sql: "SELECT ended_at FROM runs" })).toEqual([{ ended_at: null }]);
  first.dispose();
  await firstTrace.dispose({});

  const nextTrace = createSqliteTraceProvider(options, { open: () => db });
  const recovered = withAiTracing({ lifecycle: createRunLifecycle({ eventLog }), sink: nextTrace.port });
  await recovered.rehydrate({});
  await nextTrace.port.flush?.();
  expect(db.query({ sql: "SELECT outcome, ended_at, error_code FROM runs" })).toEqual([
    { outcome: 'failed', ended_at: expect.any(Number), error_code: 'RUN_INTERRUPTED' },
  ]);
  expect(db.query({ sql: "SELECT COUNT(*) AS count FROM errors JOIN runs USING (trace_id)" })).toEqual([{ count: 1 }]);
  await nextTrace.dispose({});
});

describe('a failed call whose text is output', () => {
  it.each([
    ['a failed shell command and a failed MCP call', parsed('codex', codexFailures), {}],
    ['a tool output flagged as an error', parsed('claude', claudeToolError), {}],
    ['a provider body that names no message', [{ type: 'error', message: MARKER, messageIsOutput: true }], {}],
    ['a failed result that repeats the reply', parsed('claude', claudeRepeatedReply), {}],
    ['the stderr of a crashed run', [{ type: 'text_delta', delta: 'working' }], { stderr: MARKER }],
  ])('saves and exports none of it: %s', async (_name, events, options) => {
    using database = openTestTraceDatabase();
    const { saved, exported, db } = await failedRun(database.db, events, options);
    expect(saved).not.toContain(MARKER);
    expect(exported).not.toContain(MARKER);
    expect(db.query({ sql: "SELECT outcome FROM runs" })).toEqual([{ outcome: 'failed' }]);
  });

  it('still keeps what a thrown tool error and a provider message say, masked', async () => {
    using database = openTestTraceDatabase();
    const { saved, exported } = await failedRun(database.db, [
      { type: 'tool_use', id: 'call', name: 'lookup', input: {} },
      { type: 'tool_result', toolUseId: 'call', isError: true, content: MARKER, errorMessage: 'lookup refused Bearer abcdef1234567890' },
      { type: 'error', message: 'model overloaded for Bearer zyxwvu0987654321' },
    ]);
    for (const kept of [saved, exported]) {
      expect(kept).toContain('lookup refused');
      expect(kept).toContain('model overloaded');
      expect(kept).not.toContain('abcdef1234567890');
      expect(kept).not.toContain('zyxwvu0987654321');
      expect(kept).not.toContain(MARKER);
    }
  });
});
