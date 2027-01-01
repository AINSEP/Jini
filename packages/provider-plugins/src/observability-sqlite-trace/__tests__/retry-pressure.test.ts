import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'retry-'));
  const path = join(dir, 'events.db');
  const { sqlite, db } = openTestTraceDatabase(path);
  const store = createSqliteTraceStore({ path, tags: { app: 'test', scenario: 'retry', commit: 'test' }, open: () => db });
  await store.open();
  const save = (id: string) => store.recordError({ errorId: id, operation: 'save', occurredAt: 123,
    message: (id === 'rare' ? 'rare' : 'common') + 'x'.repeat(8000) });
  return { path, store, sqlite, save, async [Symbol.asyncDispose]() {
    await store.close({});
    rmSync(dir, { recursive: true, force: true });
  } };
}

it('keeps repeated and rare errors until space returns', async () => {
  await using f = await setup();
  f.sqlite.exec('PRAGMA max_page_count = ' + Number(f.sqlite.prepare('PRAGMA page_count').get()!.page_count));
  for (let i = 0; i < 8; i++) f.save(String(i));
  f.save('rare');
  await f.store.flush({});
  f.sqlite.exec('PRAGMA max_page_count = 10000');
  f.save('next');
  await f.store.flush({});
  expect(f.store.droppedWrites({})).toBe(0);
  expect(f.sqlite.prepare('SELECT error_id FROM errors ORDER BY error_id').all().map(row => row.error_id))
    .toEqual(['0','1','2','3','4','5','6','7','next','rare']);
});

it('yields while another process holds the write lock', async () => {
  await using f = await setup();
  const child = spawn(process.execPath, ['-e', `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    console.log('ready');
    setTimeout(() => db.close(), 6200);
  `, f.path]);
  const done = once(child, 'exit');
  await once(child.stdout, 'data');
  const start = performance.now();
  f.save('rare');
  await new Promise(resolve => setTimeout(resolve, 50));
  const elapsed = performance.now() - start;
  await done;
  await f.store.flush({});
  expect.soft(elapsed).toBeLessThan(1000);
  expect(f.sqlite.prepare('SELECT error_id FROM errors').all()).toEqual([{ error_id: 'rare' }]);
}, 12000);

it('counts retained writes that still cannot commit on close', async () => {
  await using f = await setup();
  f.sqlite.exec('PRAGMA max_page_count = ' + Number(f.sqlite.prepare('PRAGMA page_count').get()!.page_count));
  for (let i = 0; i < 9; i++) f.save(String(i));
  await f.store.flush({});
  expect(f.store.droppedWrites({})).toBe(0);
  await f.store.close({});
  expect(f.store.droppedWrites({})).toBe(9);
});
