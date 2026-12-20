import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as traceLoader from '../load.js';
import { enableTraceWal } from '../node-database.js';

it('keeps the WAL setup failure when closing also fails', async () => {
  const wal = new Error('cannot set WAL mode');
  const cleanup = new Error('cannot close database');
  const prepare = vi.fn(() => ({ get: () => ({ user_version: 0 }) }));
  const exec = vi.fn(() => { throw wal; });
  const close = vi.fn(() => { throw cleanup; });
  await expect(Promise.resolve().then(() => enableTraceWal({ exec, close, prepare }))).rejects.toBe(wal);
  expect(exec).toHaveBeenCalledExactlyOnceWith('PRAGMA journal_mode = WAL');
  expect(close).toHaveBeenCalledTimes(1);
});

it('exports the real synchronous database opener and uses it in the trace loader', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jini-trace-opener-'));
  try {
    const settings = { path: join(root, 'nested', 'trace.sqlite') };
    const open = traceLoader.openSqliteTraceDatabase;
    const db = open(settings);
    try {
      db.exec({ sql: 'CREATE TABLE sample (name TEXT)' });
      expect(db.run({ sql: 'INSERT INTO sample VALUES (?)', params: ['trace'] })).toBe(1);
      expect(db.query({ sql: 'SELECT name FROM sample' })).toEqual([{ name: 'trace' }]);
    } finally {
      db.close();
    }
    const loadProviders = vi.fn(async () => ({ ports: new Map(), dispose: async () => {} }));
    const trace = await traceLoader.openSqliteTrace({ settings, loadProviders }, { manifestPath: 'trace-manifest.json' });
    try {
      expect(loadProviders).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ settings }),
        { factoryOptions: expect.objectContaining({ open }) },
      );
    } finally {
      await trace.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
