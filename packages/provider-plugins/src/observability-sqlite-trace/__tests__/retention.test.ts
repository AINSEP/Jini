import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAiTraceRecorder } from '@jini-ai/core/contracts/ai-trace';
import { createSqliteAiTraceSink } from '../ai-trace-sink.js';
import { pruneCompletedTraces } from '../reader.js';
import { expect, it, vi } from 'vitest';
import { createSqliteObservabilityProvider } from '../index.js';
import { serializeTraceAccess } from '../contract.js';
import { migrate } from '../schema.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'retention', commit: 'one' };

it('applies configured age retention to detached and completed trace data', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, ended_at)
    VALUES ('test', 'retention', 'one', 'finished', 1), ('test', 'retention', 'one', 'active', NULL);
    INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    VALUES ('test', 'retention', 'one', 'old', 'dispatch', 'cause', 1),
           ('other', 'retention', 'one', 'other', 'dispatch', 'cause', 1)` });
  const lease = createSqliteObservabilityProvider({ ...tags, path: ':memory:', maxAgeMs: '60000' }, { open: () => ({
    ...db, close: () => { /* The fixture owns the connection. */ },
  }) });
  lease.port.reportError({ error: new Error('recent'), context: { operation: 'dispatch', incidentId: 'recent' } });
  await lease.dispose({});
  // Expired rows go whichever tag tuple wrote them: the limits belong to the file.
  expect(await db.query({ sql: 'SELECT error_id FROM errors ORDER BY error_id' })).toEqual([{ error_id: 'recent' }]);
  expect(await db.query({ sql: 'SELECT trace_id FROM runs' })).toEqual([{ trace_id: 'active' }]);
});

it('measures the actual SQLite page budget, deleting the oldest cause before a newer one', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  const now = Date.now();
  await db.run({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    VALUES ('test', 'retention', 'one', 'large', 'dispatch', hex(zeroblob(1048576)), ?),
           ('test', 'retention', 'one', 'newer', 'dispatch', 'cause', ?)`, params: [now - 100, now] });
  const lease = createSqliteObservabilityProvider({ ...tags, path: ':memory:', maxBytes: 512 * 1024 }, { open: () => ({
    ...db, close: () => { /* The fixture owns the connection. */ },
  }) });
  lease.port.reportError({ error: new Error('recent'), context: { operation: 'dispatch', incidentId: 'recent' } });
  await lease.dispose({});
  expect(await db.query({ sql: 'SELECT error_id FROM errors ORDER BY error_id' })).toEqual([{ error_id: 'newer' }, { error_id: 'recent' }]);
});

it('trims an older commit that fills the budget before any newer row', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  const now = Date.now();
  await db.run({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    VALUES ('test', 'retention', 'older', 'large', 'dispatch', hex(zeroblob(1048576)), ?)`, params: [now - 100] });
  const lease = createSqliteObservabilityProvider({ ...tags, path: ':memory:', maxBytes: 512 * 1024 }, { open: () => ({
    ...db, close: () => { /* The fixture owns the connection. */ },
  }) });
  lease.port.reportError({ error: new Error('recent'), context: { operation: 'dispatch', incidentId: 'recent' } });
  await lease.dispose({});
  expect(await db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([{ error_id: 'recent' }]);
});

it('rejects invalid retention budgets with a typed error', () => {
  expect(() => createSqliteObservabilityProvider({ ...tags, path: ':memory:', maxBytes: -1 })).toThrow(
    expect.objectContaining({ code: 'sqlite_trace_invalid_retention', message: 'maxBytes must be a positive integer.' }),
  );
});

it('continues after a bounded maintenance pass when the file still exceeds its byte budget', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  const [schema] = await db.query({
    sql: 'SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()',
  });
  await db.run({ sql: `WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM rows WHERE n < 250)
    INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    SELECT 'test', 'retention', 'one', CAST(n AS TEXT), 'dispatch', hex(zeroblob(8192)), ? + n FROM rows`,
    params: [Date.now() - 1_000] });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // A frozen clock keeps the pass's time budget from depending on the speed of this machine.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  // Keep the original 60 KiB above the empty schema for error rows and their lazy indexes.
  const maxBytes = Number(schema?.bytes) + 60 * 1024;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags,
    retention: { maxAgeMs: 60_000, maxBytes } });
  try {
    store.recordError({ errorId: 'recent', operation: 'dispatch', message: 'recent', occurredAt: Date.now() });
    await store.flush({});
    expect(await db.query({ sql: 'SELECT count(*) AS count FROM errors' })).toEqual([{ count: 24 }]);
    await vi.advanceTimersByTimeAsync(1_000);
    // The timer starts the asynchronous pass; this read waits for its connection transaction.
    const [result] = await serializeTraceAccess(db, () => db.query({
      sql: `SELECT (page_count - freelist_count) * page_size AS bytes
        FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()`,
    }));
    expect(result?.bytes).toBeLessThanOrEqual(maxBytes);
    expect(await db.query({ sql: "SELECT message FROM errors WHERE error_id = 'recent'" })).toEqual([{ message: 'recent' }]);
  } finally {
    await store.close({});
    vi.useRealTimers();
    clock.mockRestore();
  }
});


async function recordPendingRuns(path: string) {
  using database = openTestTraceDatabase(path);
  const store = createSqliteTraceStore({ tags, open: () => database.db, path });
  const sink = createSqliteAiTraceSink({ store });
  let now = 10;
  const cancelled = createAiTraceRecorder({ sink, runId: 'cancelled', agentId: 'agent' }, { now: () => now });
  cancelled.observe({ type: 'tool_use', id: 'slow', name: 'tool', input: {} });
  // A backwards clock must not override an explicit abandonment marker.
  now = 9;
  cancelled.finish({ outcome: 'cancelled' });
  const live = createAiTraceRecorder({ sink, runId: 'live', agentId: 'agent' }, { now: () => 11 });
  live.observe({ type: 'tool_use', id: 'ongoing', name: 'tool', input: {} });
  for (const traceId of [cancelled.traceId, live.traceId]) {
    store.recordResourceSample({ ts: 11, role: 'daemon', pid: 1, rss: 100, traceId });
  }
  await store.close({});
}

function seedLegacyAndOtherScope(db: ReturnType<typeof openTestTraceDatabase>['db']) {
  return db.exec({ sql: `
    INSERT INTO runs (app, scenario, "commit", trace_id, started_at, ended_at, outcome) VALUES
      ('test', 'retention', 'one', 'legacy', 1, 10, 'cancelled'),
      ('test', 'retention', 'other', 'cancelled', 1, 10, 'cancelled');
    INSERT INTO tool_calls (app, scenario, "commit", trace_id, tool_call_id, turn_id, name, started_at)
      VALUES ('test', 'retention', 'one', 'legacy', 'old', 'old-turn', 'tool', 2),
             ('test', 'retention', 'other', 'cancelled', 'other', 'other-turn', 'tool', 2);
    INSERT INTO resource_samples (app, scenario, "commit", ts, role, pid, trace_id)
      VALUES ('test', 'retention', 'one', 11, 'daemon', 1, 'legacy'),
             ('test', 'retention', 'other', 11, 'daemon', 1, 'cancelled');
  ` });
}

async function assertRetainedScopes(db: ReturnType<typeof openTestTraceDatabase>['db']) {
  const survivors = [{ commit: 'one', trace_id: 'live' }, { commit: 'other', trace_id: 'cancelled' }];
  expect(await db.query({ sql: 'SELECT "commit", trace_id FROM runs ORDER BY "commit", trace_id' })).toEqual(survivors);
  expect(await db.query({ sql: 'SELECT "commit", trace_id FROM resource_samples ORDER BY "commit", trace_id' })).toEqual(survivors);
  expect(await db.query({ sql: 'SELECT "commit", trace_id FROM tool_calls ORDER BY "commit", trace_id' })).toEqual(survivors);
}

async function usedTraceBytes(db: ReturnType<typeof openTestTraceDatabase>['db']) {
  const [row] = await db.query({ sql: `SELECT (page_count - freelist_count) * page_size AS bytes
    FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()` });
  return Number(row?.bytes);
}

it.each([
  { mode: 'age', maxAgeMs: 20, allowance: 1_000_000 },
  { mode: 'pressure', maxAgeMs: 200, allowance: 0 },
])('prunes cancelled tool work after reopening under $mode retention', async ({ maxAgeMs, allowance }) => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-abandoned-'));
  try {
    const path = join(dir, 'trace.sqlite');
    await recordPendingRuns(path);
    using reopened = openTestTraceDatabase(path);
    const { db } = reopened;
    // The recorder already persists the open live call, so the SQL fixture only seeds legacy and other-scope rows.
    expect(await db.query({ sql: 'SELECT trace_id, ended_at, abandoned, output_text, is_error FROM tool_calls ORDER BY trace_id' }))
      .toEqual([
        { trace_id: 'cancelled', ended_at: null, abandoned: 1, output_text: null, is_error: 0 },
        { trace_id: 'live', ended_at: null, abandoned: 0, output_text: null, is_error: 0 },
      ]);
    await seedLegacyAndOtherScope(db);
    const usedBytes = () => usedTraceBytes(db);
    const maxBytes = await usedBytes() + allowance;
    await db.run({ sql: `UPDATE tool_calls SET input_text = hex(zeroblob(16384))
      WHERE "commit" = 'one' AND trace_id IN ('cancelled', 'legacy')` });
    expect(await pruneCompletedTraces({ db, tags, nowMs: 100, maxAgeMs, maxBytes, usedBytes, includeStandalone: true }))
      .toEqual({ removed: 2, overBudget: false });
    await assertRetainedScopes(db);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('yields between batches of expired signal rows and reclaims their pages', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  await db.exec({ sql: `CREATE TABLE freezes (app TEXT, scenario TEXT, "commit" TEXT, at INTEGER, duration_ms INTEGER);
    WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM rows WHERE n < 130)
    INSERT INTO freezes SELECT 'test', 'retention', 'one', n, 100 FROM rows;` });
  let elapsed = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  const run = db.run;
  db.run = async input => {
    if (input.sql.startsWith('DELETE FROM freezes')) elapsed += 60;
    return run(input);
  };
  const exec = vi.spyOn(db, 'exec');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags,
    retention: { maxAgeMs: 60_000, maxBytes: 10_000_000 } });
  try {
    const count = () => serializeTraceAccess(db, () => db.query({ sql: 'SELECT count(*) AS count FROM freezes' }));
    store.recordError({ errorId: 'recent', operation: 'dispatch', message: 'recent', occurredAt: Date.now() });
    await store.flush({});
    expect(await count()).toEqual([{ count: 30 }]);
    expect(exec).toHaveBeenCalledWith({ sql: 'PRAGMA incremental_vacuum(64)' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await count()).toEqual([{ count: 0 }]);
  } finally {
    await store.close({});
    vi.useRealTimers();
    clock.mockRestore();
  }
});
