import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { readTraceTimeline } from '../reader.js';
import { createSignalTable } from '../signal-tables.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'evidence', commit: 'one' };
const traceId = 'linked';
const secret = 'TOPAZ';
const secrets = [secret, 'execution', 'invalid_envelope'] as const;
const json: ReadonlySet<string> = new Set(['attributes', 'details', 'tags']);

const fixtures = [
  { table: 'spans', identity: { span_id: 'span', kind: 'operation', started_at: 1 },
    text: ['kind', 'name', 'outcome', 'attributes', 'error_type', 'error_message'] },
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
  store.recordError({ errorId: 'later-error', traceId, operation: secret, label: secret, code: secret, message: secret, stack: secret,
    attributes: { category: secret }, details: secret, thrown: Object.assign(new Error(secret), { code: secret }), occurredAt: 4 });
}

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
    store.recordError({ errorId: 'incident', traceId, operation: 'record', occurredAt: 2, message: secret, exactSecrets: secrets });
    await store.flush({});
    for (const { table, text } of fixtures) {
      const rows = await trace.db.query({ sql: `SELECT ${text.join(',')} FROM ${table}` });
      expect(rows.length, table).toBeGreaterThan(0);
      for (const field of text) expect(JSON.stringify(rows.map(row => row[field])), `${table}.${field}`).not.toContain(secret);
    }
    expect(await trace.db.query({ sql: 'SELECT group_id FROM error_facts' })).not.toEqual([{ group_id: 'old-group' }]);

    recordLaterEvidence(store);
    await store.flush({});
    for (const { table, text } of fixtures) {
      const rows = await trace.db.query({ sql: `SELECT ${text.join(',')} FROM ${table}` });
      expect(rows.length, table).toBeGreaterThanOrEqual(table === 'runs' ? 1 : 2);
      const evidence = JSON.stringify(rows);
      for (const value of secrets) expect(evidence, table).not.toContain(value);
    }
  } finally {
    await store.close({});
  }
});


it('publishes no report after closing between masking batches and clears pending evidence on reopen', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'evidence-batches-'));
  const path = join(folder, 'trace.sqlite');
  try {
    using writer = openTestTraceDatabase(path);
    let now = 0;
    const store = createSqliteTraceStore({ open: () => writer.db, path, tags }, { maskingClock: () => now });
    await store.open();
    await writer.db.run({ sql: `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 180)
      INSERT INTO spans(app,scenario,"commit",span_id,trace_id,kind,name,started_at,ended_at)
      SELECT ?,?,?,CAST(i AS TEXT),?,'operation',?,1,2 FROM ids`, params: [tags.app, tags.scenario, tags.commit, traceId, secret] });
    const reader = createTraceObservabilityReader({ path });
    const transaction = writer.db.transaction;
    const run = writer.db.run;
    const sizes: number[] = [];
    let changed = 0;
    let visible = '';
    let closing: Promise<void> | undefined;
    vi.spyOn(writer.db, 'run').mockImplementation(statement => {
      if (statement.sql.startsWith('UPDATE spans SET')) changed++;
      return run(statement);
    });
    vi.spyOn(writer.db, 'transaction').mockImplementation(async request => {
      changed = 0;
      const result = await transaction(request);
      if (changed > 0) {
        sizes.push(changed);
        if (!closing) {
          const spans = await reader.readTraceSpans({ traceId });
          using connection = openTestTraceDatabase(path);
          const timeline = await readTraceTimeline({ db: connection.db, by: { traceId } }, tags);
          expect(spans.spans).toHaveLength(180);
          expect(timeline.events).toHaveLength(100);
          visible = JSON.stringify([spans, timeline]);
          closing = store.close({});
          now = 2_000;
        }
      }
      return result;
    });

    store.recordError({ errorId: 'pending-report', traceId, operation: 'read', occurredAt: 3, message: secret, exactSecrets: [secret] });
    await store.flush({});
    await closing;
    expect(sizes).toEqual([64]);
    expect(visible).not.toContain(secret);
    using next = openTestTraceDatabase(path);
    expect(await next.db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([]);
    expect(await next.db.query({ sql: 'SELECT trace_id FROM trace_pending_masks' })).toEqual([{ trace_id: traceId }]);
    const before = await next.db.query({ sql: 'SELECT count(*) AS count FROM spans WHERE name = ?', params: [secret] });
    expect(before).toEqual([{ count: 116 }]);

    const reopened = createSqliteTraceStore({ open: () => next.db, path, tags });
    await reopened.open();
    expect(await next.db.query({ sql: "SELECT count(*) AS count FROM spans WHERE name <> ''" })).toEqual([{ count: 0 }]);
    await reopened.close({});
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
