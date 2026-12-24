import { expect, it } from 'vitest';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { readSqliteTraceConfiguration } from '../configuration.js';
import { crashFacts } from '@jini-ai/core/errors/group';
import { createTraceIdentifiers } from '../identifiers.js';
import { mask } from '../redaction.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'masking', commit: 'one' };

it('leaves errorText unset when the host gives none, so the store default applies', () => {
  expect(readSqliteTraceConfiguration({ settings: { path: 'trace.db' } })).not.toHaveProperty('errorText');
  expect(readSqliteTraceConfiguration({ settings: { path: 'trace.db', errorText: '' } })).not.toHaveProperty('errorText');
  expect(readSqliteTraceConfiguration({ settings: { path: 'trace.db', errorText: 'type' } }).errorText).toBe('type');
});

it('masks every text of a saved error and an AI error code alike', async () => {
  using memory = openTestTraceDatabase();
  const db = { ...memory.db, close: () => {} };
  const store = createSqliteTraceStore({
    open: () => db, path: ':memory:', tags, errorText: 'redacted', exactSecrets: ['orchid-lantern'],
  });
  store.recordError({
    errorId: 'e1', operation: 'save', occurredAt: 1_700_000_000_000, message: 'refused',
    label: 'in /Users/alice/notes', code: 'E /Users/alice/code', details: '/Users/alice/details',
    attributes: { folder: '/Users/alice/attr', 'budget.run_id': 'orchid-lantern' },
  });
  createSqliteAiTraceSink({ store }).record({
    kind: 'model_turn', traceId: 'run', turnId: 'turn', index: 0, startedAt: 1, endedAt: 2, model: null,
    input: null, output: null, reasoning: null, usage: null, costUsd: null, costSource: null, ttftMs: null,
    stopReason: null, error: 'failed', errorCode: 'orchid-lantern',
  });
  await store.flush({});

  const [row] = await db.query({ sql: 'SELECT label, code, details, attributes FROM errors' });
  expect(row).toMatchObject({ label: 'in ~/notes', code: 'E ~/code', details: '~/details' });
  expect(String(row?.attributes)).toContain('~/attr');
  expect(String(row?.attributes)).not.toContain('orchid-lantern');
  expect(await db.query({ sql: 'SELECT error_code FROM turns' })).toEqual([{ error_code: '[REDACTED:exact_secret]' }]);
  await store.close({});
});

it('gives an id the same alias with and without a report\'s own secrets', () => {
  const ids = createTraceIdentifiers({ tags, secrets: ['orchid-lantern'] });
  const record = { errorId: 'orchid-lantern-1', operation: 'process.crash', message: '', occurredAt: 0 };
  const alias = ids.error(record).errorId;
  expect(alias).not.toContain('orchid');
  expect(ids.error({ ...record, exactSecrets: ['amber-harbor'] }).errorId).toBe(alias);
  expect(ids.error({ ...record, errorId: 'amber-harbor-1', exactSecrets: ['amber-harbor'] }).errorId).not.toContain('amber');
});

it('masks a frame location while its scheme still marks the credentials', () => {
  const error = new Error('x');
  error.stack = 'Error: x\n    at run (https://user:hunter2@example.com:1:2)';
  const facts = crashFacts(error, undefined, text => mask({ text, secrets: [] }));
  expect(facts.locations).toHaveLength(1);
  expect(facts.stack).not.toContain('hunter2');
});

it('keeps token counts and no cost', async () => {
  using memory = openTestTraceDatabase();
  const db = { ...memory.db, close: () => {} };
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  store.recordAiTrace({ event: {
    kind: 'run_finished', traceId: 'run', at: 2, outcome: 'succeeded', error: null,
    totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: 5, outputTokens: 7, costUsd: 0.5 },
  } });
  await store.flush({});

  expect(await db.query({ sql: 'SELECT input_tokens, cost_usd FROM runs' })).toEqual([{ input_tokens: 5, cost_usd: null }]);
  await store.close({});
});
