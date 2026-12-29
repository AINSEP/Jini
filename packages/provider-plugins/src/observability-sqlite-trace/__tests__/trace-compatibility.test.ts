import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { clearTrace } from '../clear.js';
import { adaptTraceDriver, checkTraceSchema } from '../node-database.js';
import { pruneHeld } from '../retention-pruning.js';
import { migrate } from '../schema.js';
import { evidenceBudget, maskStoredTrace } from '../stored-evidence.js';
import { registerTraceTable } from '../trace-table-catalog.js';

function driver(sqlite: DatabaseSync) {
  return adaptTraceDriver({
    exec: sql => sqlite.exec(sql),
    prepare: sql => sqlite.prepare(sql),
    inTransaction: () => sqlite.isTransaction,
    close: () => sqlite.close(),
  });
}

it('separates reader and writer compatibility and never lowers a newer schema number', async () => {
  using sqlite = new DatabaseSync(':memory:');
  const db = driver(sqlite);
  await migrate({ db });
  sqlite.exec('PRAGMA user_version = 6; UPDATE trace_compatibility SET minimum_writer = 6');
  expect(() => checkTraceSchema(sqlite, 'reader')).not.toThrow();
  expect(() => checkTraceSchema(sqlite, 'writer')).toThrow('requires writer 6');
  await expect(migrate({ db })).rejects.toThrow('requires writer 6');
  sqlite.exec('UPDATE trace_compatibility SET minimum_writer = 5');
  await migrate({ db });
  expect(sqlite.prepare('PRAGMA user_version').get()?.user_version).toBe(6);
});

it('masks, prunes, and clears an extra table using its file catalog', async () => {
  using sqlite = new DatabaseSync(':memory:');
  const db = driver(sqlite);
  await migrate({ db });
  sqlite.exec(`CREATE TABLE trace_extra_fixture (app TEXT, scenario TEXT, "commit" TEXT, trace_id TEXT, ts INTEGER, body TEXT);
    CREATE INDEX fixture_time ON trace_extra_fixture(ts);
    CREATE INDEX fixture_trace ON trace_extra_fixture(app, scenario, "commit", trace_id);
    INSERT INTO trace_extra_fixture VALUES ('app', 'default', 'rev', 'trace', 1, '{"message":"fixture-value"}')`);
  const entry = { table: 'trace_extra_fixture', time: 'ts', text: { body: 'json' }, maxBytes: 1_000_000 } as const;
  await registerTraceTable(db, entry);
  const tags = { app: 'app', scenario: 'default', commit: 'rev' };
  const rows = () => sqlite.prepare('SELECT body FROM trace_extra_fixture').all().map(row => row.body);
  expect(await maskStoredTrace(db, tags, 'trace', ['fixture-value'], evidenceBudget())).toBe(true);
  expect(rows()).toEqual(['{"message":"[REDACTED:exact_secret]"}']);
  await registerTraceTable(db, { ...entry, maxBytes: 1 });
  await pruneHeld({ db, tags, everyTag: true, includeStandalone: true, nowMs: 2,
    maxAgeMs: 100, maxBytes: 1_000_000, usedBytes: async () => 4096 });
  expect(rows()).toEqual([]);
  sqlite.exec("INSERT INTO trace_extra_fixture VALUES ('app', 'default', 'rev', 'trace', 2, '{}')");
  await expect(clearTrace(db, { before: 3 }, () => {})).resolves.toEqual({ removed: 1 });
  expect(rows()).toEqual([]);
});

it('sizes a table that holds a share from the limit in force, not the figure saved with it', async () => {
  using sqlite = new DatabaseSync(':memory:');
  const db = driver(sqlite);
  await migrate({ db });
  sqlite.exec(`CREATE TABLE trace_extra_share (app TEXT, scenario TEXT, "commit" TEXT, trace_id TEXT, ts INTEGER, body TEXT);
    CREATE INDEX share_time ON trace_extra_share(ts);
    INSERT INTO trace_extra_share VALUES ('app', 'default', 'rev', 'trace', 1, '${'x'.repeat(8_000)}')`);
  const entry = { table: 'trace_extra_share', time: 'ts', text: { body: 'text' }, maxPercent: 40 } as const;
  const count = () => sqlite.prepare('SELECT count(*) AS count FROM trace_extra_share').get()?.count;
  const prune = (maxBytes: number) => pruneHeld({ db, tags: { app: 'app', scenario: 'default', commit: 'rev' },
    everyTag: true, includeStandalone: true, nowMs: 2, maxAgeMs: 100, maxBytes, usedBytes: async () => 4096 });
  // Saved under a tiny limit, then run with a larger one.
  await registerTraceTable(db, { ...entry, maxBytes: 1 });
  await prune(1_000_000);
  expect(count()).toBe(1);
  // Saved under a large limit, then run with a smaller one.
  await registerTraceTable(db, { ...entry, maxBytes: 1_000_000 });
  await prune(10_000);
  expect(count()).toBe(0);
});
