import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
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
