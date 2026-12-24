import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { markPendingEvidence } from '../pending-evidence.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'shutdown', commit: 'one' };
const secret = 'TOPAZ';
type Store = ReturnType<typeof createSqliteTraceStore>;

function recordSecretSpan(store: Store, traceId: string) {
  store.recordSpan({ traceId, spanId: traceId, parentSpanId: null, kind: 'operation', name: `Loading ${secret}`, startedAt: 1 });
}

function recordReport(store: Store, traceId: string) {
  expect(store.recordError({
    errorId: `report-${traceId}`, traceId, operation: 'load', occurredAt: 2, message: secret, exactSecrets: [secret],
  })).toBe(true);
}

it('publishes a queued report and masks its existing evidence on immediate close', async () => {
  using trace = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => ({ ...trace.db, close: () => {} }), path: ':memory:', tags });
  recordSecretSpan(store, 'small');
  await store.flush({});
  recordReport(store, 'small');
  await store.close({});

  const reports = await trace.db.query({ sql: 'SELECT error_id, message FROM errors' });
  expect(reports).toMatchObject([{ error_id: 'report-small' }]);
  const spans = await trace.db.query({ sql: 'SELECT name FROM spans' });
  expect(spans).toMatchObject([{ name: expect.stringMatching(/^Loading /) }]);
  expect(JSON.stringify([reports, spans])).not.toContain(secret);
  expect(await trace.db.query({ sql: 'SELECT trace_id FROM trace_pending_masks' })).toEqual([]);
});

async function withTracePath(work: (path: string) => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'trace-shutdown-'));
  try {
    await work(join(folder, 'trace.sqlite'));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

it('leaves a marker for every queued report after the shared close budget expires', () => withTracePath(async path => {
  using writer = openTestTraceDatabase(path);
  let now = 0;
  const store = createSqliteTraceStore({ open: () => writer.db, path, tags }, { maskingClock: () => now });
  for (const id of ['first', 'second', 'third']) recordSecretSpan(store, id);
  await store.flush({});
  const run = writer.db.run;
  vi.spyOn(writer.db, 'run').mockImplementation(async statement => {
    const written = await run(statement);
    if (statement.sql.startsWith('INSERT INTO "errors"') && statement.params?.includes('report-first')) {
      now = 2_000;
      void store.close({});
    }
    return written;
  });

  for (const id of ['first', 'second', 'third']) recordReport(store, id);
  await store.close({});

  using next = openTestTraceDatabase(path);
  expect(await next.db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([{ error_id: 'report-first' }]);
  expect(await next.db.query({ sql: 'SELECT trace_id FROM trace_pending_masks ORDER BY trace_id' }))
    .toEqual([{ trace_id: 'second' }, { trace_id: 'third' }]);
  const reader = createTraceObservabilityReader({ path });
  for (const traceId of ['second', 'third']) {
    const evidence = await reader.readTraceSpans({ traceId });
    expect(evidence.spans).toHaveLength(1);
    expect(JSON.stringify(evidence)).not.toContain(secret);
  }

  const reopened = createSqliteTraceStore({ open: () => next.db, path, tags });
  try {
    await reopened.open();
    expect(await next.db.query({ sql: "SELECT trace_id FROM spans WHERE name = '' ORDER BY trace_id" }))
      .toEqual([{ trace_id: 'second' }, { trace_id: 'third' }]);
    expect(await next.db.query({ sql: 'SELECT trace_id FROM trace_pending_masks' })).toEqual([]);
  } finally {
    await reopened.close({});
  }
}));

it.each([
  { elapsed: 0, name: '', pending: [] },
  { elapsed: 2_000, name: `Loading ${secret}`, pending: [{ trace_id: 'recovering' }] },
])('bounds recovery when close starts during open and $elapsed ms elapse', ({ elapsed, name, pending }) => withTracePath(async path => {
  using writer = openTestTraceDatabase(path);
  const initial = createSqliteTraceStore({ open: () => ({ ...writer.db, close: () => {} }), path, tags });
  recordSecretSpan(initial, 'recovering');
  await initial.flush({});
  await initial.close({});
  await markPendingEvidence(writer.db, 'marker', tags, 'recovering');

  let closing: Promise<void> | undefined;
  let now = 0;
  const query = writer.db.query;
  const store = createSqliteTraceStore({ open: () => ({ ...writer.db, close: () => {} }), path, tags }, { maskingClock: () => now });
  vi.spyOn(writer.db, 'query').mockImplementation(statement => {
    if (statement.sql.startsWith('SELECT id, app, scenario,') && closing === undefined) {
      closing = store.close({});
      now = elapsed;
    }
    return query(statement);
  });
  await store.open();
  expect(closing).toBeDefined();
  await closing;

  expect(await writer.db.query({ sql: 'SELECT name FROM spans' })).toEqual([{ name }]);
  expect(await writer.db.query({ sql: 'SELECT trace_id FROM trace_pending_masks' })).toEqual(pending);
}));
