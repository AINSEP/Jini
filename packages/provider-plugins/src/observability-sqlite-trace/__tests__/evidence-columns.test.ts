import { expect, it } from 'vitest';
import { createSignalTable } from '../signal-tables.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'evidence', commit: 'one' };
const traceId = 'linked';
const secret = 'TOPAZ';
const json: ReadonlySet<string> = new Set(['attributes', 'details', 'tags']);

const fixtures = [
  { table: 'spans', identity: { span_id: 'span', kind: 'operation', started_at: 1 },
    text: ['name', 'outcome', 'attributes', 'error_type', 'error_message'] },
  { table: 'errors', identity: { error_id: 'earlier', occurred_at: 1 },
    text: ['operation', 'label', 'code', 'message', 'stack', 'details', 'attributes', 'diagnostic_message'] },
  { table: 'runs', identity: { run_id: 'run', started_at: 1 },
    text: ['agent_id', 'provider', 'model', 'input_text', 'error_message', 'diagnostic_message', 'error_code', 'tags'] },
  { table: 'turns', identity: { turn_id: 'turn' },
    text: ['model', 'input_text', 'output_text', 'reasoning_text', 'error_message', 'diagnostic_message', 'error_code', 'stop_reason', 'cost_source'] },
  { table: 'tool_calls', identity: { tool_call_id: 'tool', turn_id: 'turn', started_at: 1 },
    text: ['name', 'input_text', 'output_text', 'diagnostic_message', 'error_class', 'failure_stage', 'bridge_tool_use_id', 'delegated_tool_use_id'] },
  { table: 'job_runs', identity: { job_id: 'job', attempt: 1, state: 'failed', at: 1 },
    text: ['name', 'queue', 'error_code'] },
  { table: 'run_retries', identity: { run_id: 'run', attempt: 1, at: 1 }, text: ['error_code'] },
  { table: 'error_facts', identity: { error_id: 'earlier', group_id: 'old-group', grouped_by: 'location',
    line: 1, synthetic: 0, occurred_at: 1 }, text: ['origin', 'type', 'code', 'file', 'function_name'] },
] as const;

it('masks each stored linked evidence column and regroups the masked error facts', async () => {
  using trace = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => trace.db, path: ':memory:', tags });
  await store.open();
  try {
    for (const table of ['job_runs', 'run_retries', 'error_facts'] as const) {
      for (const statement of createSignalTable(table)) await trace.db.run(statement);
    }
    for (const { table, identity, text } of fixtures) {
      const row = { app: tags.app, scenario: tags.scenario, commit: tags.commit,
        ...(table === 'error_facts' ? {} : { trace_id: traceId }), ...identity,
        ...Object.fromEntries(text.map(field => [field, json.has(field) ? JSON.stringify({ value: secret }) : secret])),
      };
      const columns = Object.keys(row);
      await trace.db.run({ sql: `INSERT INTO ${table} (${columns.map(field => '"' + field + '"').join(',')})
        VALUES (${columns.map(() => '?').join(',')})`, params: Object.values(row) });
    }
    store.recordError({ errorId: 'incident', traceId, operation: 'record', occurredAt: 2, message: secret, exactSecrets: [secret] });
    await store.flush({});
    for (const { table, text } of fixtures) {
      const rows = await trace.db.query({ sql: `SELECT ${text.join(',')} FROM ${table}` });
      expect(rows.length, table).toBeGreaterThan(0);
      for (const field of text) expect(JSON.stringify(rows.map(row => row[field])), `${table}.${field}`).not.toContain(secret);
    }
    expect(await trace.db.query({ sql: 'SELECT group_id FROM error_facts' })).not.toEqual([{ group_id: 'old-group' }]);

    store.recordAiTrace({ event: { kind: 'run_started', traceId, runId: 'run', agentId: secret, at: 3,
      provider: secret, model: secret, sessionId: null, input: { text: secret, chars: secret.length }, tags: [secret] } });
    store.signals.record({ kind: 'ai_run_retry', traceId, runId: 'run', attempt: 2, at: 3, errorCode: secret, delayMs: null });
    await store.flush({});
    expect(JSON.stringify(await trace.db.query({ sql: 'SELECT agent_id, provider, model, input_text, tags FROM runs' }))).not.toContain(secret);
    expect(JSON.stringify(await trace.db.query({ sql: 'SELECT error_code FROM run_retries' }))).not.toContain(secret);
  } finally {
    await store.close({});
  }
});
