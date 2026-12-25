import { expect, it } from 'vitest';
import { createSignalTable } from '../signal-tables.js';
import { createSqliteTraceStore } from '../store.js';
import { protectEvidenceReader } from '../withheld-evidence-reads.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'evidence', commit: 'one' };
const traceId = 'linked';
const secret = 'TOPAZ';
const secrets = [secret, 'execution', 'invalid_envelope'] as const;
const json: ReadonlySet<string> = new Set(['attributes', 'details', 'locations', 'tags']);

const fixtures = [
  { table: 'spans', identity: { span_id: 'span', kind: 'operation', started_at: 1 },
    text: ['kind', 'name', 'outcome', 'attributes', 'error_type', 'error_message'] },
  { table: 'errors', identity: { error_id: 'earlier', occurred_at: 1 },
    text: ['operation', 'label', 'level', 'code', 'message', 'stack', 'details', 'attributes', 'diagnostic_message'] },
  { table: 'runs', identity: { run_id: 'run', started_at: 1 },
    text: ['agent_id', 'provider', 'model', 'input_text', 'error_message', 'diagnostic_message', 'error_code', 'tags'] },
  { table: 'turns', identity: { turn_id: 'turn' },
    text: ['model', 'input_text', 'output_text', 'reasoning_text', 'error_message', 'diagnostic_message', 'error_code', 'stop_reason', 'cost_source'] },
  { table: 'tool_calls', identity: { tool_call_id: 'tool', turn_id: 'turn', started_at: 1 },
    text: ['name', 'input_text', 'output_text', 'diagnostic_message', 'error_class', 'failure_stage', 'bridge_tool_use_id', 'delegated_tool_use_id'] },
  { table: 'job_runs', identity: { job_id: 'job', attempt: 1, state: 'failed', at: 1 },
    text: ['name', 'queue', 'error_code'] },
  { table: 'run_retries', identity: { run_id: 'run', attempt: 1, at: 1 }, text: ['error_code'] },
  { table: 'crashes', identity: { crash_id: 'earlier', occurred_at: 1 },
    text: ['role', 'app_version', 'reason', 'last_operation', 'error_type', 'error_code', 'locations'] },
  { table: 'error_facts', identity: { error_id: 'earlier', group_id: 'old-group', grouped_by: 'location',
    line: 1, synthetic: 0, occurred_at: 1 }, text: ['origin', 'type', 'code', 'file', 'function_name'] },
] as const;

function recordLaterEvidence(store: ReturnType<typeof createSqliteTraceStore>) {
  const payload = { text: secret, chars: secret.length };
  store.recordSpan({ spanId: 'later-span', traceId, parentSpanId: null, kind: secret, name: secret,
    attributes: { category: secret }, startedAt: 3 });
  store.finishSpan({ spanId: 'later-span', name: secret, outcome: secret, failed: true, endedAt: 4,
    errorType: secret, errorMessage: secret, attributes: { category: secret } });
  store.recordAiTrace({ event: { kind: 'run_started', traceId, runId: 'run', agentId: secret, at: 3,
    provider: secret, model: secret, sessionId: null, input: payload, tags: [secret] } });
  store.recordAiTrace({ event: { kind: 'model_turn', traceId, turnId: 'later-turn', index: 1, startedAt: 3, endedAt: 4,
    model: secret, input: payload, output: payload, reasoning: payload, usage: null, costUsd: null, costSource: null,
    ttftMs: null, stopReason: secret, error: secret, errorCode: secret } });
  store.recordAiTrace({ event: { kind: 'tool_call', traceId, toolCallId: 'later-tool', turnId: 'later-turn',
    name: secret, input: payload, output: payload, isError: true, errorClass: 'execution', failureStage: 'invalid_envelope',
    errorText: secret, startedAt: 3, endedAt: 4, bridgeToolUseId: secret, delegatedToolUseId: secret } });
  store.recordAiTrace({ event: { kind: 'run_finished', traceId, at: 4, outcome: 'failed', error: { message: secret, code: secret },
    totals: { turns: 1, toolCalls: 1, toolErrors: 1, inputTokens: null, outputTokens: null, costUsd: null } } });
  store.signals.record({ kind: 'job_run', traceId, jobId: 'later-job', name: secret, queue: secret, attempt: 1,
    state: 'failed', maxAttempts: null, at: 4, enqueuedAt: 2, startedAt: 3, endedAt: 4, errorCode: secret });
  store.signals.record({ kind: 'ai_run_retry', traceId, runId: 'run', attempt: 2, at: 3, errorCode: secret, delayMs: null });
  store.signals.record({ kind: 'process_crash', at: 4, crashId: 'later-crash', traceId, role: 'main',
    launchId: null, reason: secret, exitCode: null, appVersion: secret, lastOperation: secret });
  store.recordError({ errorId: 'later-error', traceId, operation: secret, label: secret, level: secret, code: secret, message: secret, stack: secret,
    attributes: { category: secret }, details: secret, thrown: Object.assign(new Error(secret), { code: secret }), occurredAt: 4 });
}

async function seedEvidence(store: ReturnType<typeof createSqliteTraceStore>, db: ReturnType<typeof openTestTraceDatabase>['db']) {
  store.signals.record({ kind: 'process_crash', at: 1, crashId: 'schema', traceId: null, role: 'main',
    launchId: null, reason: null, exitCode: null, appVersion: null });
  await store.flush({});
  for (const table of ['job_runs', 'run_retries', 'error_facts'] as const) {
    for (const statement of createSignalTable(table)) await db.run(statement);
  }
  for (const { table, identity, text } of fixtures) {
    const row = { ...tags, ...(table === 'error_facts' ? {} : { trace_id: traceId }), ...identity,
      ...Object.fromEntries(text.map(field => [field, json.has(field) ? JSON.stringify({ value: secret }) : secret])),
    };
    const columns = Object.keys(row);
    await db.run({ sql: `INSERT INTO ${table} (${columns.map(field => '"' + field + '"').join(',')})
      VALUES (${columns.map(() => '?').join(',')})`, params: Object.values(row) });
  }
}

async function expectProtected(db: Pick<ReturnType<typeof openTestTraceDatabase>['db'], 'query'>) {
  for (const { table, text } of fixtures) {
    const rows = await db.query({ sql: `SELECT ${text.join(',')} FROM ${table}` });
    expect(rows.length, table).toBeGreaterThan(0);
    const evidence = JSON.stringify(rows);
    for (const value of secrets) expect(evidence, table).not.toContain(value);
  }
}

it.each([{ size: 'small', oversized: false }, { size: 'large', oversized: true }])(
  'protects each evidence column on a $size trace before and after a report', async ({ oversized }) => {
    using trace = openTestTraceDatabase();
    const store = createSqliteTraceStore({ open: () => trace.db, path: ':memory:', tags });
    await store.open();
    try {
      await seedEvidence(store, trace.db);
      if (oversized) await trace.db.run({
        sql: `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM ids WHERE i < 260)
          INSERT INTO spans (app, scenario, "commit", span_id, trace_id, kind, name, started_at)
          SELECT ?, ?, ?, CAST(i AS TEXT), ?, 'operation', ?, 1 FROM ids`,
        params: [tags.app, tags.scenario, tags.commit, traceId, secret],
      });
      store.recordError({ errorId: 'incident', traceId, operation: 'record', occurredAt: 2, message: secret, exactSecrets: secrets });
      await store.flush({});
      const reader = oversized ? await protectEvidenceReader(trace.db) : trace.db;
      await expectProtected(reader);
      const groups = await reader.query({ sql: 'SELECT group_id FROM error_facts WHERE error_id = ?',
        params: ['earlier'] });
      expect(groups).not.toEqual([{ group_id: 'old-group' }]);

      recordLaterEvidence(store);
      await store.flush({});
      await expectProtected(reader);
    } finally {
      await store.close({});
    }
  },
);

const safeText: Readonly<Record<string, string>> = {
  app: 'Scope chosen by the host, shared by all tables.',
  scenario: 'Scope chosen by the host, shared by all tables.',
  commit: 'Scope chosen by the host, shared by all tables.',
  trace_id: 'Protected trace join key.',
  parent_trace_id: 'Protected trace join key.',
  span_id: 'Protected span join key.',
  parent_span_id: 'Protected span join key.',
  run_id: 'Protected run join key.',
  turn_id: 'Protected turn join key.',
  session_id: 'Protected session join key.',
  tool_call_id: 'Protected tool join key.',
  job_id: 'Protected job join key.',
  error_id: 'Protected incident join key.',
  crash_id: 'Protected incident join key shared by the crash and error rows.',
  launch_id: 'Provider-generated launch join key.',
  'runs.outcome': 'Closed set of AI run states.',
  'job_runs.state': 'Validated set of job states.',
  'resource_samples.role': 'Closed set of process roles on resource samples.',
  'withheld_traces.owner_token': 'Authenticated, encrypted rule; key stays outside the database.',
};

it('classifies every real schema text column on a trace-linked table', async () => {
  using trace = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => trace.db, path: ':memory:', tags });
  await store.open();
  for (const table of ['job_runs', 'run_timings', 'run_retries', 'error_facts'] as const) {
    for (const statement of createSignalTable(table)) await trace.db.run(statement);
  }
  store.signals.record({ kind: 'process_crash', at: 1, crashId: 'schema', traceId, role: 'main',
    launchId: null, reason: null, exitCode: null, appVersion: null });
  await store.flush({});
  const fields = await trace.db.query({
    sql: `SELECT tbl.name AS table_name, col.name AS column_name
      FROM sqlite_schema tbl CROSS JOIN pragma_table_info(tbl.name) col
      WHERE tbl.type = 'table' AND col.type = 'TEXT'
        AND EXISTS (SELECT 1 FROM pragma_table_info(tbl.name) WHERE name = 'trace_id')`,
  });
  const evidence = await import('../evidence-masking.js');
  const unclassified = fields.filter(field => {
    const table = String(field.table_name);
    const name = String(field.column_name);
    return !evidence.TEXT_COLUMNS[table]?.includes(name) && !(safeText[table + '.' + name] ?? safeText[name]);
  });
  expect(unclassified).toEqual([]);
  expect(fields.some(field => field.table_name === 'run_retries')).toBe(true);
  expect(fields.some(field => field.table_name === 'crashes')).toBe(true);
  expect(fields.some(field => field.table_name === 'withheld_traces')).toBe(true);
  await store.close({});
});
