import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'trace-pressure-'));
  const path = join(dir, 'trace.sqlite');
  const { sqlite, db } = openTestTraceDatabase(path);
  const store = createSqliteTraceStore({ path, tags: { app: 'test', scenario: 'disk', commit: 'one' }, open: () => db });
  await store.open();
  // Spread receipts across five operations so repeat folding cannot hide a missing write.
  const report = (id: string, at: number) => store.recordError({ errorId: id, operation: 'save.' + (at % 5), occurredAt: at,
    message: id === 'rare' ? 'Invoice failed' : 'Refresh failed' });
  return { path, store, sqlite, report, async [Symbol.asyncDispose]() {
    await store.close({});
    rmSync(dir, { recursive: true, force: true });
  } };
}

it('keeps the rare incident through slow commits, a queued clear and restart', async () => {
  await using f = await fixture();
  const wait = new Int32Array(new SharedArrayBuffer(4));
  f.sqlite.function('pause_write', () => Atomics.wait(wait, 0, 0, 3));
  f.sqlite.exec('CREATE TEMP TRIGGER slow AFTER INSERT ON errors WHEN new.occurred_at % 50 = 0 BEGIN SELECT pause_write(); END');
  for (let i = 0; i < 500; i++) f.report(String(i), i);
  f.report('rare', 500);
  const clearing = f.store.clear({ before: 250 });
  f.report('next', 501);
  await clearing;
  await f.store.close({});
  using reopened = openTestTraceDatabase(f.path);
  expect(reopened.sqlite.prepare('SELECT count(*) AS n FROM errors').get()).toEqual({ n: 252 });
  expect(reopened.sqlite.prepare("SELECT message FROM errors WHERE error_id = 'rare'").get()).toEqual({ message: 'Invoice failed' });
});

it('reserves room for a failure after routine samples fill the queue', async () => {
  await using f = await fixture();
  for (let ts = 0; ts < 2500; ts++) f.store.recordResourceSample({ ts, role: 'daemon', pid: 1, rss: 1 });
  expect(f.store.droppedWrites({})).toBeGreaterThan(0);
  f.report('rare', 3000);
  await f.store.flush({});
  expect(f.sqlite.prepare('SELECT error_id FROM errors').all()).toEqual([{ error_id: 'rare' }]);
});

it('accounts for a locked write and resumes on the next transaction', async () => {
  await using f = await fixture();
  using lock = openTestTraceDatabase(f.path);
  f.sqlite.exec('PRAGMA busy_timeout = 10');
  lock.sqlite.exec('BEGIN IMMEDIATE');
  f.report('busy', 100);
  await f.store.flush({});
  expect(f.sqlite.prepare('SELECT error_id FROM errors').all()).toEqual([]);
  expect(f.store.droppedWrites({})).toBe(0);
  lock.sqlite.exec('ROLLBACK');
  f.report('rare', 200);
  await f.store.flush({});
  expect(f.store.droppedWrites({})).toBe(0);
  expect(f.sqlite.prepare('SELECT error_id FROM errors ORDER BY error_id').all()).toEqual([{ error_id: 'busy' }, { error_id: 'rare' }]);
});

it('a crash after insert but before commit leaves the preceding incident intact', async () => {
  await using f = await fixture();
  f.report('rare', 100);
  await f.store.close({});
  const script = fileURLToPath(new URL('./crash-write.ts', import.meta.url));
  const child = spawn(process.execPath, ['--import', 'tsx', script, f.path], { stdio: ['ignore', 'ignore', 'inherit'] });
  expect(await once(child, 'exit')).toEqual([null, 'SIGKILL']);
  using reopened = openTestTraceDatabase(f.path);
  expect(reopened.sqlite.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  expect(reopened.sqlite.prepare('SELECT error_id FROM errors').all()).toEqual([{ error_id: 'rare' }]);
});

it('counts refused records on a full trace file and can write again after space returns', async () => {
  await using f = await fixture();
  const pages = Number(f.sqlite.prepare('PRAGMA page_count').get()!.page_count);
  f.sqlite.exec('PRAGMA max_page_count = ' + pages);
  for (let i = 0; i < 160; i++) f.report(String(i), i);
  await f.store.flush({});
  const saved = Number(f.sqlite.prepare('SELECT count(*) AS n FROM errors').get()!.n);
  expect(saved).toBeLessThan(160);
  expect(f.store.droppedWrites({})).toBe(0);
  f.sqlite.exec('PRAGMA max_page_count = 10000');
  f.report('rare', 200);
  await f.store.flush({});
  expect(f.store.droppedWrites({})).toBe(0);
  expect(f.sqlite.prepare('SELECT count(*) AS n FROM errors').get()).toEqual({ n: 161 });
  expect(f.sqlite.prepare("SELECT message FROM errors WHERE error_id = 'rare'").get()).toEqual({ message: 'Invoice failed' });
});

it('retries a folded burst and preserves every occurrence alongside the rare incident', async () => {
  await using f = await fixture();
  using lock = openTestTraceDatabase(f.path);
  f.sqlite.exec('PRAGMA busy_timeout = 10');
  lock.sqlite.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < 160; i++) f.report(String(i), 100);
  f.report('rare', 100);
  await f.store.flush({});
  expect(f.sqlite.prepare('SELECT count(*) AS n FROM errors').get()).toEqual({ n: 0 });
  lock.sqlite.exec('ROLLBACK');
  await f.store.flush({});
  expect(f.store.droppedWrites({})).toBe(0);
  const totals = f.sqlite.prepare(`SELECT message, count(*) AS rows,
    sum(coalesce(json_extract(attributes, '$."error.occurrences"'), 1)) AS total
    FROM errors GROUP BY message ORDER BY message`).all();
  expect(totals).toEqual([
    { message: 'Invoice failed', rows: 1, total: 1 },
    { message: 'Refresh failed', rows: 128, total: 160 },
  ]);
});
