import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'withholding', commit: 'one' };
const secret = 'TOPAZ';
const target = 'linked';
type Store = ReturnType<typeof createSqliteTraceStore>;

function report(store: Store, traceId = target, errorId = traceId, exactSecret = secret) {
  expect(store.recordError({
    errorId, traceId, operation: 'test', message: exactSecret, occurredAt: 2, exactSecrets: [exactSecret],
  })).toBe(true);
}

function span(store: Store, spanId = 'span', traceId = target, text = secret) {
  store.recordSpan({ traceId, spanId, parentSpanId: null, kind: 'operation', name: text, startedAt: 1 });
}

function inFile(work: (path: string) => Promise<void>) {
  return async () => {
    const folder = mkdtempSync(join(tmpdir(), 'trace-withholding-'));
    try { await work(join(folder, 'trace.sqlite')); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  };
}

function writer(path: string, exactSecrets: readonly string[] = [], capture?: 'full') {
  const connection = openTestTraceDatabase(path);
  const store = createSqliteTraceStore({ open: () => connection.db, path, tags, exactSecrets, ...(capture ? { capture } : {}) });
  return { ...connection, store };
}

async function seedSpans(db: ReturnType<typeof writer>['db'], count: number, text = secret) {
  await db.run({
    sql: `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < ?)
      INSERT INTO spans(app,scenario,"commit",span_id,trace_id,kind,name,started_at,ended_at)
      SELECT ?,?,?,CAST(i AS TEXT),?,'operation',?,1,2 FROM ids`,
    params: [count, tags.app, tags.scenario, tags.commit, target, text],
  });
}

it('keeps a second store from writing queued secret text after the report commits', inFile(async path => {
  using first = writer(path);
  using second = writer(path);
  await first.store.open();
  await second.store.open();
  const transact = second.db.transaction;
  let entered!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(second.db, 'transaction').mockImplementationOnce(async ({ work }) => {
    entered();
    await resume;
    return transact({ work });
  });
  span(second.store, 'queued', target, 'step ' + secret);
  const flushed = second.store.flush({});
  await waiting;
  try {
    report(first.store);
    await first.store.flush({});
  } finally {
    release();
    await flushed;
  }
  expect(await first.db.query({ sql: 'SELECT name FROM spans' })).toEqual([{ name: 'step [REDACTED:exact_secret]' }]);
  await first.store.close({});
  await second.store.close({});
}));

it('can open a second store while the first has a report queued', inFile(async path => {
  using first = writer(path);
  using second = writer(path, [], 'full');
  await first.store.open();
  span(first.store, 'early');
  await first.store.flush({});
  report(first.store);
  await second.store.open();
  await first.store.flush({});
  span(second.store, 'later', target, 'later ' + secret);
  second.store.recordAiTrace({ event: { kind: 'run_started', traceId: target, runId: 'shared-run', at: 3,
    agentId: 'agent', model: 'model-v1', provider: null, sessionId: null,
    input: { text: 'request ' + secret, chars: 8 + secret.length }, tags: [] } });
  await second.store.flush({});
  expect(await second.db.query({ sql: 'SELECT span_id, name FROM spans ORDER BY span_id' }))
    .toEqual([{ span_id: 'early', name: expect.any(String) }, { span_id: 'later', name: 'later [REDACTED:exact_secret]' }]);
  expect(JSON.stringify(await second.db.query({ sql: 'SELECT name FROM spans' }))).not.toContain(secret);
  expect(await second.db.query({ sql: 'SELECT model, input_text FROM runs' }))
    .toEqual([{ model: 'model-v1', input_text: 'request [REDACTED:exact_secret]' }]);
  expect(JSON.stringify(await second.db.query({ sql: 'SELECT owner_token FROM withheld_traces' }))).not.toContain(secret);
  await first.store.close({});
  await second.store.close({});
}));

it('reads the committed rule even after many other traces report secrets', inFile(async path => {
  using trace = writer(path);
  report(trace.store);
  await trace.store.flush({});
  for (let i = 0; i < 129; i++) report(trace.store, 'other-' + i);
  span(trace.store);
  await trace.store.flush({});
  expect(await trace.db.query({ sql: 'SELECT name FROM spans' })).toEqual([{ name: '[REDACTED:exact_secret]' }]);
  await trace.store.close({});
}));

it('drains several accepted reports on immediate close', inFile(async path => {
  using trace = writer(path);
  span(trace.store);
  await trace.store.flush({});
  const transaction = vi.spyOn(trace.db, 'transaction');
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  try {
    for (const id of ['one', 'two', 'three']) report(trace.store, target, id);
    await trace.store.close({});
  } finally {
    clock.mockRestore();
  }
  expect(transaction).toHaveBeenCalledTimes(3);
  using reader = openTestTraceDatabase(path);
  const rows = await reader.db.query({ sql: 'SELECT error_id, message FROM errors ORDER BY error_id' });
  expect(rows.map(row => row.error_id)).toEqual(['one', 'three', 'two']);
  expect(JSON.stringify([rows, await reader.db.query({ sql: 'SELECT name FROM spans' })])).not.toContain(secret);
}));

it('applies both secrets from successive reports on a trace', inFile(async path => {
  using trace = writer(path);
  const other = 'AMETHYST';
  span(trace.store, 'early', target, secret + ' and ' + other);
  report(trace.store);
  await trace.store.flush({});
  report(trace.store, target, 'next', other);
  span(trace.store, 'later', target, secret + ' and ' + other);
  await trace.store.flush({});
  const rows = JSON.stringify(await trace.db.query({ sql: 'SELECT name FROM spans' }));
  expect(rows).not.toContain(secret);
  expect(rows).not.toContain(other);
  expect(rows).toContain(' and ');
  await trace.store.close({});
}));

it.each(['legacy-token', 'v1:broken'])('blanks subsequent writes with an unreadable rule (%s)', (token) => inFile(async path => {
  using first = writer(path);
  report(first.store);
  await first.store.flush({});
  await first.db.run({ sql: 'UPDATE withheld_traces SET owner_token = ?', params: [token] });
  await first.store.close({});
  using second = writer(path);
  span(second.store);
  await second.store.flush({});
  expect(await second.db.query({ sql: 'SELECT name FROM spans' })).toEqual([{ name: '' }]);
  await second.store.close({});
})());

it('keeps large traces out of reads without rewriting them at report time', inFile(async path => {
  using trace = writer(path);
  await trace.store.open();
  await seedSpans(trace.db, 100_000);
  const run = vi.spyOn(trace.db, 'run');
  const query = vi.spyOn(trace.db, 'query');
  report(trace.store);
  await trace.store.flush({});
  expect(run.mock.calls.length + query.mock.calls.length).toBeLessThan(32);
  expect(await trace.db.query({ sql: 'SELECT message FROM errors' })).toHaveLength(1);
  expect(await trace.db.query({ sql: 'SELECT name FROM spans LIMIT 1' })).toEqual([{ name: secret }]);
  const view = await createTraceObservabilityReader({ path }).readTraceSpans({ traceId: target });
  expect(view.spans.length).toBeGreaterThan(0);
  expect(JSON.stringify(view)).not.toContain(secret);
  await trace.store.close({});
}));

it('withholds linked text even if its lookup index is missing', inFile(async path => {
  using trace = writer(path);
  const exec = trace.db.exec;
  vi.spyOn(trace.db, 'exec').mockImplementation(statement => {
    if (statement.sql.startsWith('CREATE INDEX IF NOT EXISTS errors_by_trace')) throw new Error('Index unavailable');
    return exec(statement);
  });
  await trace.store.open();
  await seedSpans(trace.db, 1);
  await trace.db.exec({ sql: 'DROP INDEX spans_by_trace' });
  report(trace.store);
  await trace.store.flush({});
  expect(await trace.db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([{ error_id: target }]);
  const view = await createTraceObservabilityReader({ path }).readTraceSpans({ traceId: target });
  expect(view.spans.length).toBeGreaterThan(0);
  expect(JSON.stringify(view)).not.toContain(secret);
  await trace.store.close({});
}));

it('withholds a trace whose text exceeds the byte budget even below the row limit', inFile(async path => {
  using trace = writer(path);
  await trace.store.open();
  await seedSpans(trace.db, 2, (secret + 'π').repeat(80_000));
  report(trace.store);
  await trace.store.flush({});
  expect(await trace.db.query({ sql: 'SELECT owner_token FROM withheld_traces' })).toEqual([{ owner_token: null }]);
  expect(await trace.db.query({ sql: 'SELECT length(name) AS size FROM spans LIMIT 1' })).toEqual([{ size: 480_000 }]);
  const view = await createTraceObservabilityReader({ path }).readTraceSpans({ traceId: target });
  expect(JSON.stringify(view)).not.toContain(secret);
  await trace.store.close({});
}));

it('resumes bounded blanking on a second connection and retains its marker until the trace is gone', inFile(async path => {
  using trace = writer(path);
  await trace.store.open();
  await seedSpans(trace.db, 270);
  report(trace.store);
  await trace.store.flush({});
  const { createWithheldMaintenance } = await import('../withheld-maintenance.js');
  const maintain = createWithheldMaintenance();
  await maintain(trace.db, { before: 0, keepGoing: () => false });
  const remaining = async () => Number((await trace.db.query({
    sql: 'SELECT count(*) AS count FROM spans WHERE name = ?', params: [secret],
  }))[0]?.count);
  expect(await remaining()).toBeGreaterThan(0);
  expect(await remaining()).toBeLessThan(270);

  using next = openTestTraceDatabase(path);
  const resume = createWithheldMaintenance();
  for (let pass = 0; pass < 10; pass++) {
    if (!await resume(next.db, { before: Date.now() + 1, keepGoing: () => true })) break;
  }
  expect(await remaining()).toBe(0);
  expect(await next.db.query({ sql: 'SELECT trace_id FROM withheld_traces' })).toEqual([{ trace_id: target }]);
  await trace.store.clear({ before: 2 });
  expect(await next.db.query({ sql: 'SELECT trace_id FROM withheld_traces' })).toEqual([{ trace_id: target }]);
  await trace.store.clear({});
  expect(await next.db.query({ sql: 'SELECT trace_id FROM withheld_traces' })).toEqual([]);
  await trace.store.close({});
}));

it('protects crash text written by a second store on a withheld trace', inFile(async path => {
  using first = writer(path);
  using second = writer(path);
  report(first.store);
  await first.store.flush({});
  second.store.signals.record({
    kind: 'process_crash', crashId: 'crash', traceId: target, role: 'main', launchId: null, exitCode: null,
    reason: secret, lastOperation: secret, appVersion: secret, at: 3,
  });
  await second.store.flush({});
  const [crash] = await first.db.query({ sql: 'SELECT * FROM crashes' });
  expect(crash).toMatchObject({ crash_id: 'crash', role: 'main', reason: '[REDACTED:exact_secret]', last_operation: '[REDACTED:exact_secret]', app_version: '[REDACTED:exact_secret]', occurred_at: 3 });
  expect(JSON.stringify(await first.db.query({ sql: "SELECT message FROM errors WHERE error_id = 'crash'" }))).not.toContain(secret);
  await first.store.close({});
  await second.store.close({});
}));

it('retains an aged marker when a second writer first creates a linked table during maintenance', inFile(async path => {
  using first = writer(path);
  using second = writer(path);
  report(first.store);
  await first.store.flush({});
  await first.db.exec({ sql: 'DELETE FROM errors; UPDATE withheld_traces SET created_at = 0' });
  await second.store.open();
  const transaction = first.db.transaction;
  vi.spyOn(first.db, 'transaction').mockImplementationOnce(async request => {
    second.store.signals.record({
      kind: 'ai_run_timing', traceId: target, runId: 'later',
      waitedMs: 1, firstReplyMs: null, approvalWaitMs: null,
    });
    await second.store.flush({});
    return transaction(request);
  });
  const { createWithheldMaintenance } = await import('../withheld-maintenance.js');
  await createWithheldMaintenance()(first.db, { before: Date.now(), keepGoing: () => true });
  expect(await first.db.query({ sql: 'SELECT trace_id FROM run_timings' })).toEqual([{ trace_id: target }]);
  expect(await first.db.query({ sql: 'SELECT trace_id FROM withheld_traces' })).toEqual([{ trace_id: target }]);
  await first.store.close({});
  await second.store.close({});
}));

it('keeps protection when a second writer creates a linked table after the clear fence', inFile(async path => {
  using first = writer(path);
  using second = writer(path);
  report(first.store);
  await first.store.flush({});
  await second.store.open();
  const transaction = first.db.transaction;
  let calls = 0;
  vi.spyOn(first.db, 'transaction').mockImplementation(async request => {
    calls += 1;
    if (calls === 2) {
      second.store.signals.record({ kind: 'ai_run_timing', traceId: target, runId: 'later',
        waitedMs: 1, firstReplyMs: null, approvalWaitMs: null });
      await second.store.flush({});
    }
    return transaction(request);
  });
  await first.store.clear({});
  expect(await first.db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([]);
  expect(await first.db.query({ sql: 'SELECT trace_id FROM run_timings' })).toEqual([{ trace_id: target }]);
  expect(await first.db.query({ sql: 'SELECT trace_id FROM withheld_traces' })).toEqual([{ trace_id: target }]);
  await first.store.close({});
  await second.store.close({});
}));

it('leaves a large trace readable when a report only repeats a secret of the store', inFile(async path => {
  using trace = writer(path, [secret]);
  await trace.store.open();
  await seedSpans(trace.db, 300, 'ordinary');
  report(trace.store);
  await trace.store.flush({});
  expect(await trace.db.query({ sql: 'SELECT 1 FROM withheld_traces' })).toEqual([]);
  expect(JSON.stringify(await trace.db.query({ sql: 'SELECT message FROM errors' }))).not.toContain(secret);
  const view = await createTraceObservabilityReader({ path }).readTraceSpans({ traceId: target });
  expect(view.spans[0]).toMatchObject({ name: 'ordinary' });
  await trace.store.close({});
}));

it('leaves a trace that outgrew the limit readable when its secret was removed before', inFile(async path => {
  using trace = writer(path);
  report(trace.store);
  await trace.store.flush({});
  for (let i = 0; i < 300; i++) span(trace.store, 'span-' + i, target, 'step ' + secret);
  report(trace.store, target, 'again');
  await trace.store.flush({});
  const names = await trace.db.query({ sql: 'SELECT DISTINCT name FROM spans' });
  expect(JSON.stringify(names)).toContain('step ');
  expect(JSON.stringify(names)).not.toContain(secret);
  expect(await trace.db.query({ sql: 'SELECT owner_token IS NULL AS blank FROM withheld_traces' })).toEqual([{ blank: 0 }]);
  await trace.store.close({});
}));

it('masks a second secret from earlier evidence after its first report rolled back', inFile(async path => {
  using trace = writer(path);
  const other = 'AMETHYST';
  span(trace.store, 'early', target, 'step ' + other);
  report(trace.store);
  await trace.store.flush({});
  const transact = trace.db.transaction;
  // Fail after the work and before the commit, on the batch and on its record by record retry.
  const failing = vi.spyOn(trace.db, 'transaction').mockImplementation(({ work }) => transact({ work: async () => {
    await work();
    throw new Error('disk full');
  } }));
  report(trace.store, target, 'lost', other);
  await trace.store.flush({}).catch(() => undefined);
  failing.mockRestore();
  report(trace.store, target, 'again', other);
  await trace.store.flush({});
  const names = JSON.stringify(await trace.db.query({ sql: 'SELECT name FROM spans' }));
  expect(names).toContain('step ');
  expect(names).not.toContain(other);
  await trace.store.close({});
}));

it('masks an earlier queued report when many traces report secrets', inFile(async path => {
  using trace = writer(path);
  const failed = { operation: 'test', message: 'step ' + secret, occurredAt: 2, exactSecrets: [secret] };
  trace.store.recordError({ ...failed, errorId: target, traceId: target });
  for (let i = 0; i < 129; i++) report(trace.store, 'other-' + i);
  await trace.store.flush({});
  const [row] = await trace.db.query({ sql: 'SELECT message FROM errors WHERE error_id = ?', params: [target] });
  expect(row?.message).toContain('step ');
  expect(row?.message).not.toContain(secret);
  await trace.store.close({});
}));

it('masks the trace an error is saved under when a repeated report names no trace', inFile(async path => {
  using trace = writer(path);
  const failed = { errorId: 'shared', operation: 'test', message: 'failed', occurredAt: 2 };
  trace.store.recordError({ ...failed, traceId: target });
  span(trace.store, 'early', target, 'step ' + secret);
  await trace.store.flush({});
  trace.store.recordError({ ...failed, exactSecrets: [secret] });
  await trace.store.flush({});
  const names = JSON.stringify(await trace.db.query({ sql: 'SELECT name FROM spans' }));
  expect(names).toContain('step ');
  expect(names).not.toContain(secret);
  await trace.store.close({});
}));

it('keeps newly masked evidence readable while a large trace waits for cleanup', inFile(async path => {
  using trace = writer(path);
  await trace.store.open();
  await seedSpans(trace.db, 100_000);
  report(trace.store);
  await trace.store.flush({});
  span(trace.store, '0-new', target, 'recent ' + secret);
  await trace.store.flush({});
  expect(await trace.db.query({ sql: 'SELECT name FROM spans LIMIT 1' })).toEqual([{ name: secret }]);
  const reader = createTraceObservabilityReader({ path });
  const read = async () => JSON.stringify(await reader.readTraceSpans({ traceId: target }));
  expect(await read()).not.toContain(secret);
  expect(await read()).toContain('recent [REDACTED:exact_secret]');
  await trace.store.close({});
}));

it('keeps a masked suffix through maintenance and hides it again for a newly reported secret', inFile(async path => {
  using trace = writer(path);
  await trace.store.open();
  await seedSpans(trace.db, 300);
  report(trace.store);
  await trace.store.flush({});
  using second = writer(path);
  span(second.store, '0-after', target, 'another ' + secret);
  await second.store.flush({});
  const { createWithheldMaintenance } = await import('../withheld-maintenance.js');
  const maintain = createWithheldMaintenance();
  for (let i = 0; i < 4; i++) await maintain(trace.db, { before: 0, keepGoing: () => true });
  const reader = createTraceObservabilityReader({ path });
  const read = async () => JSON.stringify(await reader.readTraceSpans({ traceId: target }));
  expect(await read()).toContain('another [REDACTED:exact_secret]');
  report(trace.store, target, 'again', 'another');
  await trace.store.flush({});
  expect(await read()).not.toContain('another');
  await second.store.close({});
  await trace.store.close({});
}));
