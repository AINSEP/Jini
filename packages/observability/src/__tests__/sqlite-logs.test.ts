import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { createSqliteLogStore } from '../log-file.js';
import { readServerLogs } from '../server-logs/read-server-logs.js';

it('masks before storage, pages same-time matches, expires and clears across reopen', () => {
  using db = new DatabaseSync(':memory:');
  let time = 100;
  const options = { maxEntries: 3, maxAgeMs: 50, now: () => new Date(time) };
  const logs = createSqliteLogStore({ db }, options);
  const source = 'server';
  logs.append({ source, level: 'info', message: 'oldest' });
  logs.append({ source, level: 'warn', message: 'Authorization: Bearer private-token-123456' });
  logs.append({ source, level: 'debug', message: 'debug' });
  logs.append({ source, level: 'error', message: 'failed' });
  expect(JSON.stringify(db.prepare('SELECT line FROM jini_server_logs').all())).not.toContain('private-token');
  const reopened = createSqliteLogStore({ db }, options);
  const last = reopened.page({ level: 'warn', limit: 1 });
  expect(last).toMatchObject({ matched: 2, buffered: 3, truncated: true, entries: [{ seq: 4 }] });
  expect(reopened.page({ level: 'warn', beforeSeq: 4 }).entries.map(row => row.seq)).toEqual([2]);
  expect(readServerLogs({ logs, }, { level: 'error' }).entries).toHaveLength(1);
  time += 51;
  expect(logs.read().entries).toEqual([]);
  reopened.append({ source, level: 'info', message: 'new' });
  expect(logs.read().entries[0]?.seq).toBe(5);
  logs.clear();
  expect(reopened.read().entries).toEqual([]);
});

it('fits the newest UTF-8 line within the byte budget', () => {
  using db = new DatabaseSync(':memory:');
  const logs = createSqliteLogStore({ db }, { maxBytes: 200 });
  for (let i = 0; i < 3; i++) logs.append({ source: 'daemon', level: 'info', message: '界'.repeat(300) });
  expect(logs.read().entries).toHaveLength(1);
  expect(db.prepare('SELECT sum(bytes) AS size FROM jini_server_logs').get()?.size).toBeLessThanOrEqual(200);
});

/** SQLite itself undoes the whole transaction here, so the store's own rollback then fails as well. */
function refuseWrites(db: DatabaseSync) {
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON jini_server_logs BEGIN SELECT RAISE(ROLLBACK, 'log disk is full'); END");
}

it('contains a failed write, hands the host its first cause and the count, and recovers', () => {
  using db = new DatabaseSync(':memory:');
  const failures: { message: string; lost: number }[] = [];
  const logs = createSqliteLogStore({ db }, { onWriteFailure: ({ error, lost }) => {
    failures.push({ message: (error as Error).message, lost });
    throw new Error('the host handler failed too');
  } });
  const entry = { source: 'server', level: 'info', message: 'one' } as const;
  expect(logs.append(entry)).toBe(true);
  refuseWrites(db);
  expect(logs.append({ ...entry, message: 'two' })).toBe(false);
  expect(logs.append({ ...entry, message: 'three' })).toBe(false);
  expect(failures).toEqual([{ message: 'log disk is full', lost: 1 }, { message: 'log disk is full', lost: 2 }]);
  expect(logs.lostCount()).toBe(2);
  db.exec('DROP TRIGGER refuse');
  expect(logs.append({ ...entry, message: 'four' })).toBe(true);
  expect(logs.read().entries.map(({ message }) => message)).toEqual(['one', 'four']);
});

it('keeps work in the caller\'s own transaction when a log write inside it fails', () => {
  using db = new DatabaseSync(':memory:');
  const logs = createSqliteLogStore({ db }, { onWriteFailure: () => {} });
  db.exec("CREATE TABLE work (id INTEGER); CREATE TRIGGER refuse BEFORE INSERT ON jini_server_logs BEGIN SELECT RAISE(ABORT, 'refused'); END; BEGIN; INSERT INTO work VALUES (1)");
  expect(logs.append({ source: 'server', level: 'info', message: 'lost' })).toBe(false);
  db.exec('COMMIT');
  expect(db.prepare('SELECT id FROM work').all()).toEqual([{ id: 1 }]);
});

it('warns once per outage on the console, without the cause, when the host gave no handler', () => {
  using db = new DatabaseSync(':memory:');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const logs = createSqliteLogStore({ db });
    const entry = { source: 'server', level: 'info', message: 'x' } as const;
    refuseWrites(db);
    logs.append(entry);
    logs.append(entry);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).toContain('could not be stored');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('log disk is full');
    db.exec('DROP TRIGGER refuse');
    logs.append(entry);
    refuseWrites(db);
    logs.append(entry);
    expect(warn).toHaveBeenCalledTimes(2);
  } finally { warn.mockRestore(); }
});
