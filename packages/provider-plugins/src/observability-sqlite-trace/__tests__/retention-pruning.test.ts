import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SqliteTraceDatabase, SqlValue } from '../contract.js';
import { pruneCompletedTraces } from '../reader.js';
import { pruneHeld } from '../retention-pruning.js';
import { createRetentionMaintenance } from '../retention.js';
import { migrate } from '../schema.js';
import { createSignalTable } from '../signal-tables.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'pruning', commit: 'one' };
const TIME_INDEXES = {
  runs: 'runs_by_ended', turns: 'turns_by_ended', tool_calls: 'tool_calls_by_ended', spans: 'spans_by_ended',
  errors: 'errors_by_time', resource_samples: 'resource_samples_by_context',
};
let db: SqliteTraceDatabase;
beforeEach(async () => {
  db = openTestTraceDatabase().db;
  await migrate({ db });
});
afterEach(async () => { await db.close({}); });

function retention() {
  return { db, tags, nowMs: 100, maxAgeMs: 50, maxBytes: 1_000_000, usedBytes: async () => 0, includeStandalone: true };
}

async function errors(count: number, { bytes = 1, occurredAt = 1 } = {}) {
  await db.run({ sql: `WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM rows WHERE n < ?)
    INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    SELECT 'test', 'pruning', 'one', CAST(n AS TEXT), 'op', hex(zeroblob(?)), ? + n FROM rows`,
    params: [count, bytes, occurredAt] });
}

async function count(table: string) {
  const [row] = await db.query({ sql: `SELECT count(*) AS count FROM ${table}` });
  return Number(row?.count);
}

async function usedBytes() {
  const [row] = await db.query({ sql: `SELECT (page_count - freelist_count) * page_size AS bytes
    FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()` });
  return Number(row?.bytes);
}

test('each table is read in time order from its index, without sorting it', async () => {
  const query = db.query;
  const searches: { sql: string; params?: readonly SqlValue[] }[] = [];
  db.query = statement => {
    if (statement.sql.includes('ORDER BY')) searches.push(statement);
    return query(statement);
  };
  await pruneCompletedTraces(retention());
  expect(searches).toHaveLength(Object.keys(TIME_INDEXES).length);
  for (const [position, index] of Object.values(TIME_INDEXES).entries()) {
    const { sql, params = [] } = searches[position]!;
    const plan = (await query({ sql: `EXPLAIN QUERY PLAN ${sql}`, params })).map(row => String(row.detail)).join('\n');
    expect(plan).toContain(index);
    // A sort of rows sharing one timestamp is fine; sorting the whole result is not.
    expect(plan).not.toContain('USE TEMP B-TREE FOR ORDER BY');
  }
});

test('size pressure removes the oldest rows of a signal table too', async () => {
  for (const statement of createSignalTable('process_samples')) await db.run(statement);
  await db.run({ sql: `INSERT INTO process_samples (app, scenario, "commit", at, role)
    VALUES ('test', 'pruning', 'one', 60, 'daemon'), ('test', 'pruning', 'one', 61, 'daemon')` });
  await errors(1, { occurredAt: 70 });
  let measured = 0;
  // Over the limit on the first measure only. Nothing here is old enough to expire.
  const result = await pruneCompletedTraces({ ...retention(), usedBytes: async () => (measured++ === 0 ? 2_000_000 : 0) });
  expect(result).toEqual({ removed: 1, overBudget: false });
  expect(await count('process_samples')).toBe(1);
  expect(await count('errors')).toBe(1);
});

test('size pressure drops routine jobs before older crash incidents or failed jobs', async () => {
  for (const statement of createSignalTable('job_runs')) await db.run(statement);
  await db.run({ sql: `INSERT INTO job_runs (app, scenario, "commit", job_id, attempt, name, state, at) VALUES
    ('test', 'pruning', 'one', 'old-failure', 1, 'build', 'failed', 55),
    ('test', 'pruning', 'one', 'recent-success', 1, 'build', 'succeeded', 80)` });
  await db.run({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    VALUES ('test', 'pruning', 'one', 'crash', 'process.crash', 'Crashed', 60)` });
  let measured = 0;
  expect(await pruneCompletedTraces({ ...retention(), usedBytes: async () => measured++ === 0 ? 2_000_000 : 0 }))
    .toEqual({ removed: 1, overBudget: false });
  expect(await db.query({ sql: 'SELECT job_id FROM job_runs' })).toEqual([{ job_id: 'old-failure' }]);
  expect(await db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([{ error_id: 'crash' }]);

  measured = 0;
  expect(await pruneCompletedTraces({ ...retention(), usedBytes: async () => measured++ === 0 ? 2_000_000 : 0 }))
    .toEqual({ removed: 1, overBudget: false });
  expect(await count('job_runs')).toBe(0);
  expect(await count('errors')).toBe(1);
});

test('a failed job can still expire by age', async () => {
  for (const statement of createSignalTable('job_runs')) await db.run(statement);
  await db.run({ sql: `INSERT INTO job_runs (app, scenario, "commit", job_id, attempt, name, state, at)
    VALUES ('test', 'pruning', 'one', 'expired', 1, 'build', 'failed', 20)` });
  expect(await pruneCompletedTraces(retention())).toEqual({ removed: 1, overBudget: false });
  expect(await count('job_runs')).toBe(0);
});

test('saved warnings are held to the age limit and the size limit', async () => {
  for (const statement of createSignalTable('runaway_warnings')) await db.run(statement);
  await db.run({ sql: `INSERT INTO runaway_warnings (app, scenario, "commit", at, role, state, cause)
    VALUES ('test', 'pruning', 'one', 10, 'main', 'shown', 'cpu'), ('test', 'pruning', 'one', 60, 'main', 'shown', 'cpu'),
      ('test', 'pruning', 'one', 61, 'main', 'ended', 'cpu')` });
  // The limit is 50 old at 100, so only the first row has expired.
  expect(await pruneCompletedTraces(retention())).toEqual({ removed: 1, overBudget: false });
  let measured = 0;
  await pruneCompletedTraces({ ...retention(), usedBytes: async () => (measured++ === 0 ? 2_000_000 : 0) });
  const rows = await db.query({ sql: 'SELECT at FROM runaway_warnings' });
  expect(rows.map(row => Number(row.at))).toEqual([61]);
});

test('candidates are searched for outside the write transaction', async () => {
  await errors(3);
  const { query, transaction } = db;
  let writing = false;
  const searchedWhileWriting: boolean[] = [];
  db.query = statement => {
    if (statement.sql.includes('ORDER BY')) searchedWhileWriting.push(writing);
    return query(statement);
  };
  db.transaction = async input => {
    writing = true;
    try { return await transaction(input); } finally { writing = false; }
  };
  expect(await pruneCompletedTraces(retention())).toEqual({ removed: 3, overBudget: false });
  expect(searchedWhileWriting.length).toBeGreaterThan(0);
  expect(searchedWhileWriting).not.toContain(true);
});

test('rows another connection removed after they were chosen are skipped', async () => {
  await errors(2);
  await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, ended_at)
    VALUES ('test', 'pruning', 'one', 'gone', 1), ('test', 'pruning', 'one', 'kept', 1)` });
  const transaction = db.transaction;
  let raced = false;
  db.transaction = async input => {
    if (!raced) await db.exec({ sql: `DELETE FROM runs WHERE trace_id = 'gone'; DELETE FROM errors WHERE error_id = '1'` });
    raced = true;
    return transaction(input);
  };
  expect(await pruneCompletedTraces(retention())).toEqual({ removed: 2, overBudget: false });
  expect([await count('runs'), await count('errors')]).toEqual([0, 0]);
});

test('a pass stops after the batch in which its host says to', async () => {
  await errors(250);
  // Late enough that all 250 rows have expired, so only the stop keeps the pass from removing them.
  expect(await pruneCompletedTraces({ ...retention(), nowMs: 1_000, keepGoing: () => false })).toEqual({ removed: 100, overBudget: false });
});

test('a file far over budget comes down to it in a few passes', async () => {
  await errors(3_000, { bytes: 1_024, occurredAt: 100 });
  const maxBytes = Math.ceil(await usedBytes() / 4);
  let passes = 0;
  let overBudget = true;
  while (overBudget && passes < 6) {
    ({ overBudget } = await pruneCompletedTraces({ ...retention(), maxBytes, usedBytes }));
    passes += 1;
  }
  expect(overBudget).toBe(false);
  expect(passes).toBeLessThanOrEqual(4);
  expect(await count('errors')).toBeGreaterThan(0);
});

test.each([
  { passMs: 20, pauseMs: 1_000 },
  { passMs: 700, pauseMs: 7_000 },
])('a pass taking $passMs ms is followed by a pause of $pauseMs ms', async ({ passMs, pauseMs }) => {
  // Enough rows that one time-limited batch leaves the budget exceeded.
  await errors(300, { bytes: 4_096, occurredAt: Date.now() });
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const transaction = db.transaction;
  db.transaction = input => { now += passMs; return transaction(input); };
  const serialized = vi.fn();
  const serialize = <T>(work: () => Promise<T>) => { serialized(); return work(); };
  const report = vi.fn();
  const maintenance = createRetentionMaintenance({ tags, retention: { maxAgeMs: 60_000, maxBytes: 4_096 }, serialize, report });
  // Each batch takes passMs, so the 50 ms budget allows three fast batches or one slow one.
  try {
    await maintenance.start(db);
    await vi.advanceTimersByTimeAsync(pauseMs - 1);
    expect(serialized).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(serialized).toHaveBeenCalledTimes(2);
    expect(report).not.toHaveBeenCalled();
  } finally {
    await maintenance.stop();
    vi.useRealTimers();
    clock.mockRestore();
  }
});

test('opening an existing version 5 file adds the time indexes without raising its version', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-indexes-'));
  try {
    const path = join(dir, 'trace.sqlite');
    const added = Object.values(TIME_INDEXES).filter(name => name.endsWith('_by_ended'));
    {
      using existing = openTestTraceDatabase(path);
      await migrate({ db: existing.db });
      for (const name of added) await existing.db.exec({ sql: `DROP INDEX ${name}` });
    }
    using reopened = openTestTraceDatabase(path);
    await migrate({ db: reopened.db });
    const indexes = await reopened.db.query({ sql: "SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name" });
    expect(indexes.map(row => row.name)).toEqual(expect.arrayContaining(added));
    expect(await reopened.db.query({ sql: 'PRAGMA user_version' })).toEqual([{ user_version: 5 }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('counts a partial removal of a run and trims expired markers within that batch', async () => {
  await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, ended_at)
    VALUES ('test', 'pruning', 'one', 'old-run', 10);
    WITH RECURSIVE markers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM markers WHERE n < 10000)
    INSERT INTO trace_counters (name, value) SELECT 'expired:old-marker-' || n, n FROM markers;` });
  await errors(250);
  await db.exec({ sql: "UPDATE errors SET trace_id = 'old-run'" });
  const result = await pruneHeld({ ...retention(), nowMs: 1_000, keepGoing: () => false });
  expect(result).toMatchObject({ removed: 100, pending: true });
  expect(await count('runs')).toBe(1);
  expect(await count('errors')).toBe(150);
  const [markers] = await db.query({ sql: "SELECT count(*) AS count FROM trace_counters WHERE name LIKE 'expired:%'" });
  expect(markers?.count).toBe(10_000);
});


test('bounds eligibility checks and resumes past an entirely ineligible candidate window', async () => {
  using trace = openTestTraceDatabase();
  const handle = trace.db;
  await migrate({ db: handle });
  await handle.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, started_at)
    VALUES ('test', 'pruning', 'one', 'open-run', 0);
    WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 1000)
    INSERT INTO spans(app,scenario,"commit",span_id,trace_id,kind,name,started_at,ended_at)
    SELECT 'test','pruning','one',CAST(i AS TEXT),
      CASE WHEN i = 101 THEN 'detached' ELSE 'open-run' END,'operation','work',1,2 FROM ids` });
  let examined = 0;
  trace.sqlite.function('observe_candidate', () => { examined++; return 1; });
  const query = handle.query;
  handle.query = statement => query(statement.sql.includes('ORDER BY') && statement.sql.includes('FROM spans local')
    ? { ...statement, sql: statement.sql.replace('NOT EXISTS (SELECT 1 FROM runs owner', 'observe_candidate() AND NOT EXISTS (SELECT 1 FROM runs owner') }
    : statement);
  const options = { ...retention(), db: handle, keepGoing: () => false };
  const first = await pruneHeld(options);
  expect(examined).toBe(100);
  expect(first).toMatchObject({ removed: 0, pending: true });
  examined = 0;
  expect(await pruneHeld(options)).toMatchObject({ removed: 1 });
  expect(examined).toBe(100);
});

test('pressure resumes an ineligible window before removing newer rows from another table', async () => {
  await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, started_at)
    VALUES ('test', 'pruning', 'one', 'active', 1);
    WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 180)
    INSERT INTO spans (app, scenario, "commit", trace_id, span_id, kind, name, started_at, ended_at)
    SELECT 'test', 'pruning', 'one', 'active', CAST(i AS TEXT), 'operation', 'span', 1, 60 FROM ids;
    INSERT INTO spans (app, scenario, "commit", trace_id, span_id, kind, name, started_at, ended_at)
    VALUES ('test', 'pruning', 'one', 'closed', 'old', 'operation', 'span', 1, 61);` });
  await errors(1, { occurredAt: 90 });
  const options = { ...retention(), usedBytes: async () => 2_000_000, keepGoing: () => false };
  expect(await pruneHeld(options)).toMatchObject({ removed: 0, pending: true });
  expect(await count('errors')).toBe(1);
  expect(await pruneHeld(options)).toMatchObject({ removed: 1 });
  expect(await db.query({ sql: "SELECT span_id FROM spans WHERE span_id = 'old'" })).toEqual([]);
  expect(await count('errors')).toBe(1);
  for (let pass = 0; pass < 3 && await count('errors') > 0; pass++) await pruneHeld(options);
  expect(await count('errors')).toBe(0);
});

test('active span and tool checks seek into incomplete child indexes', async () => {
  const original = db.query;
  const plans: string[] = [];
  db.query = async statement => {
    if (statement.sql.includes('FROM spans active') || statement.sql.includes('FROM tool_calls child')) {
      const rows = await original({ ...statement, sql: `EXPLAIN QUERY PLAN ${statement.sql}` });
      plans.push(...rows.map(row => String(row.detail)));
    }
    return original(statement);
  };
  await errors(1);
  await pruneHeld(retention());
  expect(plans.some(line => line.includes('SEARCH active USING INDEX spans_active_trace'))).toBe(true);
  expect(plans.some(line => line.includes('SEARCH child USING INDEX tool_calls_active_started'))).toBe(true);
  expect(plans.some(line => line.includes('SEARCH child USING INDEX tool_calls_active_results'))).toBe(true);
});

test('the facts of an error leave with it, even when they are newer than the age limit', async () => {
  for (const statement of createSignalTable('error_facts')) await db.run(statement);
  await db.run({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, started_at, ended_at)
    VALUES ('test', 'pruning', 'one', 'old', 1, 2)` });
  await db.run({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, trace_id, operation, message, occurred_at)
    VALUES ('test', 'pruning', 'one', 'failed', 'old', 'op', 'message', 90)` });
  await db.run({ sql: `INSERT INTO error_facts (app, scenario, "commit", error_id, group_id, grouped_by, type, synthetic, occurred_at)
    VALUES ('test', 'pruning', 'one', 'failed', 'group', 'message', 'Error', 0, 90),
      ('test', 'pruning', 'one', 'other', 'group', 'message', 'Error', 0, 90)` });
  await pruneCompletedTraces(retention());
  expect(await count('errors')).toBe(0);
  expect(await db.query({ sql: 'SELECT error_id FROM error_facts' })).toEqual([{ error_id: 'other' }]);
});

test('retains recent errors when their parent run is removed under byte pressure', async () => {
  await db.exec({ sql: `INSERT INTO runs (app, scenario, "commit", trace_id, ended_at)
    VALUES ('test', 'pruning', 'one', 'run', 61)` });
  await errors(1, { occurredAt: 59 });
  await db.exec({ sql: "UPDATE errors SET trace_id = 'run'" });
  let measured = 0;
  const result = await pruneCompletedTraces({ ...retention(), usedBytes: async () => measured++ === 0 ? 2_000_000 : 0 });
  expect(result).toEqual({ removed: 1, overBudget: false });
  expect(await count('runs')).toBe(0);
  expect(await count('errors')).toBe(1);
  await pruneCompletedTraces({ ...retention(), nowMs: 120 });
  expect(await count('errors')).toBe(0);
});

test('strict retention removes older failed jobs and incidents before routine jobs', async () => {
  for (const statement of createSignalTable('job_runs')) await db.run(statement);
  await db.run({ sql: `INSERT INTO job_runs (app, scenario, "commit", job_id, attempt, name, state, at) VALUES
    ('test', 'pruning', 'one', 'old-failure', 1, 'build', 'failed', 55),
    ('test', 'pruning', 'one', 'recent-success', 1, 'build', 'succeeded', 80)` });
  await db.run({ sql: `INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    VALUES ('test', 'pruning', 'one', 'crash', 'process.crash', 'Crashed', 60)` });
  let measured = 0;
  expect(await pruneCompletedTraces({ ...retention(), strictOldestFirst: true, usedBytes: async () => measured++ === 0 ? 2_000_000 : 0 }))
    .toEqual({ removed: 1, overBudget: false });
  expect(await db.query({ sql: 'SELECT job_id FROM job_runs' })).toEqual([{ job_id: 'recent-success' }]);
  expect(await db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([{ error_id: 'crash' }]);

  measured = 0;
  expect(await pruneCompletedTraces({ ...retention(), strictOldestFirst: true, usedBytes: async () => measured++ === 0 ? 2_000_000 : 0 }))
    .toEqual({ removed: 1, overBudget: false });
  expect(await count('job_runs')).toBe(1);
  expect(await count('errors')).toBe(0);
});

test('table limits override age and bound payload before the overall file budget applies', async () => {
  for (const statement of createSignalTable('process_samples')) await db.run(statement);
  await db.run({ sql: `INSERT INTO process_samples (app, scenario, "commit", at, role)
    VALUES ('test', 'pruning', 'one', 60, 'daemon'), ('test', 'pruning', 'one', 95, 'daemon')` });
  await errors(2, { bytes: 500 });
  const policy = { process_samples: { maxAgeMs: 20 }, errors: { maxAgeMs: 200, maxBytes: 1500 } };
  await pruneHeld({ ...retention(), tableLimits: policy });
  expect(await db.query({ sql: 'SELECT at FROM process_samples' })).toEqual([{ at: 95 }]);
  expect(await db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([{ error_id: '2' }]);
});

test('under the overall cap samples go before older job history regardless of setting order', async () => {
  for (const table of ['job_runs', 'process_samples'] as const) {
    for (const statement of createSignalTable(table)) await db.run(statement);
  }
  await db.run({ sql: `INSERT INTO process_samples (app, scenario, "commit", at, role)
    VALUES ('test', 'pruning', 'one', 95, 'daemon')` });
  await db.run({ sql: `INSERT INTO job_runs (app, scenario, "commit", job_id, attempt, name, state, at)
    VALUES ('test', 'pruning', 'one', 'one', 1, 'sync', 'succeeded', 60)` });
  let measures = 0;
  await pruneHeld({ ...retention(), tableLimits: { job_runs: { maxAgeMs: 100 }, process_samples: { maxAgeMs: 100 } },
    usedBytes: async () => measures++ === 0 ? 2_000_000 : 0 });
  expect(await count('process_samples')).toBe(0);
  expect(await count('job_runs')).toBe(1);
});

test('ordered retention protects the current launch and treats crash records separately', async () => {
  const { currentLaunchId } = await import('../launch.js');
  await db.exec({ sql: `CREATE TABLE launches (app, scenario, "commit", launch_id, stopped_at, last_seen_at);
    CREATE TABLE crashes (app, scenario, "commit", occurred_at);
    INSERT INTO crashes VALUES ('test','pruning','one',60), ('test','pruning','one',95);
    INSERT INTO launches VALUES ('test','pruning','one','past',60,60)` });
  await db.run({ sql: "INSERT INTO launches VALUES ('test','pruning','one',?,NULL,1)", params: [currentLaunchId()] });
  await pruneHeld({ ...retention(), tableLimits: { crashes: { maxAgeMs: 10 }, launches: { maxAgeMs: 20 } } });
  expect(await db.query({ sql: 'SELECT occurred_at FROM crashes' })).toEqual([{ occurred_at: 95 }]);
  expect(await db.query({ sql: 'SELECT launch_id FROM launches' })).toEqual([{ launch_id: currentLaunchId() }]);
});

test('validates every provider table limit before retention starts', async () => {
  const { readSqliteTraceConfiguration } = await import('../configuration.js');
  const settings = { path: ':memory:', tableLimits: { errors: { maxAgeMs: 100 } } };
  expect(readSqliteTraceConfiguration({ settings }).retention?.tableLimits).toEqual(settings.tableLimits);
  for (const tableLimits of [{ unknown: { maxBytes: 1 } }, { errors: { maxAgeMs: -1 } }]) {
    expect(() => readSqliteTraceConfiguration({ settings: { ...settings, tableLimits } })).toThrow();
  }
});

test('can enforce a table byte cap on a driver without dbstat', async () => {
  await errors(2, { bytes: 500, occurredAt: 60 });
  const query = db.query;
  db.query = request => {
    if (request.sql.includes('pragma_module_list')) return [];
    if (request.sql.includes('FROM dbstat')) throw new Error('no such table: dbstat');
    return query(request);
  };
  await pruneHeld({ ...retention(), tableLimits: { errors: { maxBytes: 1500 } } });
  expect(await db.query({ sql: 'SELECT error_id FROM errors' })).toEqual([{ error_id: '2' }]);
});
