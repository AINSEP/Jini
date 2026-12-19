import Database from 'better-sqlite3';
import { sqliteKernel, withSyncSqliteTransaction } from '@jini-ai/db/kernel/sqlite';
import { migrate } from '@jini-ai/db/migrate';
import { expect, test } from 'vitest';
import { createSyncSqliteFencedEnqueue } from '../sql/index.js';
import { sqlMigrations, sqlStore } from './fenced-sql-fixtures.js';

test('sync fenced enqueue shares the caller transaction and the async worker schema', async () => {
  const db = new Database(':memory:');
  const kernel = sqliteKernel({ source: db });
  try {
    await migrate({ kernel, ledgerTable: 'outbox_test_migrations', steps: sqlMigrations('outbox') });
    const connection = {
      get inTransaction() { return db.inTransaction; },
      prepare: (sql: string) => db.prepare<(string | number)[]>(sql),
    };
    const enqueue = createSyncSqliteFencedEnqueue({ db: connection, table: 'outbox', createId: () => 'delivery' });
    const input = { intent: { scope: 'desktop', idempotencyKey: 'key', event: { name: 'notice', count: 1 } } };
    expect(() => enqueue(input)).toThrow('requires an active SQLite transaction');
    const failure = new Error('undo producer writes');
    expect(() => withSyncSqliteTransaction({ db, work: () => {
      expect(enqueue(input)).toEqual({ status: 'inserted' });
      throw failure;
    } })).toThrow(failure);
    expect(await sqlStore(kernel, 'outbox').claimReady({
      scope: 'desktop', nowIso: '2026-01-01T00:00:00.000Z', batchSize: 1, claimLeaseMs: 1000,
    })).toEqual([]);
    withSyncSqliteTransaction({ db, work: () => {
      expect(enqueue(input)).toEqual({ status: 'inserted' });
      expect(enqueue({ intent: { ...input.intent, event: { count: 1, name: 'notice' } } })).toEqual({ status: 'existing' });
      expect(enqueue({ intent: { ...input.intent, event: { name: 'notice', count: 2 } } }))
        .toEqual({ status: 'conflict', reason: 'request-digest-mismatch' });
    } });
    expect(await sqlStore(kernel, 'outbox').claimReady({
      scope: 'desktop', nowIso: '2026-01-01T00:00:00.000Z', batchSize: 1, claimLeaseMs: 1000,
    })).toEqual([expect.objectContaining({ id: 'delivery', event: input.intent.event, attempts: 1 })]);
  } finally {
    await kernel.close();
    db.close();
  }
});
