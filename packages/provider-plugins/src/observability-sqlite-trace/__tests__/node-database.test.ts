import { expect, it, vi } from 'vitest';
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
