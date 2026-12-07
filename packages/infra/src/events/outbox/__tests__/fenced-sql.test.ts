import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { PGlite } from '@electric-sql/pglite';
import { type KyselyKernel } from '@jini-ai/db/kernel';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';
import { openMemorySqliteKernel, openSqliteFileKernel } from '@jini-ai/db/kernel/sqlite';
import { executeDdl, migrate, sourceChecksum } from '@jini-ai/db/migrate';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { fencedOutboxConformance, type EnqueueIntent, type FencedConformanceSubject } from '../index.js';
import { createSqlFencedOutbox, createSqlFencedOutboxMigration, type SqlFencedOutboxTransaction, withSqlFencedOutboxTransaction } from '../sql/index.js';
import { deferredValue } from './fenced-fixtures.js';
import { NOW } from './fixtures.js';

const table = 'test_fenced_outbox';
const migrationOptions = { ledgerTable: 'test_fenced_migrations' };
const migrations = [createSqlFencedOutboxMigration({ table, executeDdl, sourceChecksum })];
const event = { operation: 'activate', payload: { enabled: true } };
const intent: EnqueueIntent<typeof event> = { scope: 'scope', event, idempotencyKey: 'key', requestDigest: 'digest' };
const claimInput = { scope: intent.scope, nowIso: NOW, claimLeaseMs: 1_000, batchSize: 3 };
const openKernels: KyselyKernel<unknown>[] = [];
afterEach(async () => { for (const kernel of openKernels.splice(0)) await kernel.close(); });

async function openDb(dialect: 'sqlite' | 'postgres'): Promise<KyselyKernel<unknown>> {
  const kernel = dialect === 'sqlite' ? openMemorySqliteKernel({ open: (path, options) => new Database(path, options) }) : openPgliteKernel({ PGlite });
  openKernels.push(kernel);
  await migrate({ kernel, steps: migrations, ...migrationOptions });
  await kernel.execute(sql`CREATE TABLE host_intent (intent_key TEXT PRIMARY KEY NOT NULL)`);
  return kernel;
}

function beginOn(kernel: KyselyKernel<unknown>): ReturnType<FencedConformanceSubject<typeof event, SqlFencedOutboxTransaction>['begin']> {
  const ready = deferredValue<{ transaction: SqlFencedOutboxTransaction; recordIntent(input: { key: string }): Promise<void> }>();
  const finish = deferredValue<boolean>();
  const rollback = new Error('test requested rollback');
  const open = withSqlFencedOutboxTransaction({ kernel, work: async (transaction) => {
    const run = AsyncLocalStorage.snapshot();
    ready.resolve({ transaction, recordIntent: ({ key }) => run(() => kernel.execute(sql`INSERT INTO host_intent (intent_key) VALUES (${key})`)) });
    if (!await finish.promise) throw rollback;
  } });
  const closed = open.catch((error: unknown) => {
    ready.reject(error);
    if (error !== rollback) throw error;
  });
  void closed.catch(() => {});
  return ready.promise.then(session => ({
    ...session,
    commit: async () => { finish.resolve(true); await closed; },
    rollback: async () => { finish.resolve(false); await closed; },
  }));
}

async function makeSubject(kernel: KyselyKernel<unknown>): Promise<FencedConformanceSubject<typeof event, SqlFencedOutboxTransaction>> {
  const outbox = createSqlFencedOutbox<typeof event>({ kernel, table, createId: randomUUID });
  return {
    outbox, event, conflictingEvent: { ...event, payload: { enabled: false } }, claimWhileTransactionOpen: false,
    begin: () => beginOn(kernel),
    hasIntent: async ({ key }) => (await kernel.query(sql`SELECT intent_key FROM host_intent WHERE intent_key = ${key}`)).length === 1,
  };
}

describe.each(['sqlite', 'postgres'] as const)('fenced SQL outbox [%s]', (dialect) => {
  for (const check of fencedOutboxConformance({ createSubject: async () => makeSubject(await openDb(dialect)) }, { controls: true })) {
    it(check.name, { timeout: 15_000 }, check.run);
  }

  it('uses migration history and never gives concurrent claimers the same row', { timeout: 15_000 }, async () => {
    const kernel = await openDb(dialect);
    const report = await migrate({ kernel, steps: migrations, ...migrationOptions });
    expect(report.applied).toEqual([]);
    expect(report.alreadyApplied).toEqual(['0000_fenced_outbox']);
    const outbox = createSqlFencedOutbox<typeof event>({ kernel, table, createId: randomUUID });
    await Promise.all(Array.from({ length: 8 }, (_, i) => outbox.enqueueWithReceipt({ intent: { ...intent, idempotencyKey: `key-${i}` } })));
    const claims = (await Promise.all([outbox.claimReady(claimInput), outbox.claimReady(claimInput), outbox.claimReady(claimInput)])).flat();
    expect(claims).toHaveLength(8);
    expect(new Set(claims.map(row => row.id)).size).toBe(8);
    expect(claims.every(row => row.attempts === 1)).toBe(true);
  });

  it('refuses a settled transaction and an implicit ambient enlistment', { timeout: 15_000 }, async () => {
    const kernel = await openDb(dialect);
    const outbox = createSqlFencedOutbox<typeof event>({ kernel, table, createId: randomUUID });
    const transaction = await withSqlFencedOutboxTransaction({ kernel, work: async session => session });
    await expect(outbox.enqueueWithReceipt({ intent }, { transaction })).rejects.toThrow(/live transaction/);
    await kernel.transaction(async () => {
      await expect(outbox.enqueueWithReceipt({ intent })).rejects.toThrow(/transaction session/);
    });
    expect(await outbox.claimReady(claimInput)).toEqual([]);
  });
});

it('SQLite does not expose a joined enqueue to another connection until commit, and retains it after reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fenced-outbox-'));
  const filePath = join(directory, 'outbox.db');
  const open = () => openSqliteFileKernel({ filePath, open: (path, options) => new Database(path, options) });
  try {
    const kernel = open();
    try {
      await migrate({ kernel, steps: migrations, ...migrationOptions });
      const outbox = createSqlFencedOutbox({ kernel, table, createId: randomUUID });
      await withSqlFencedOutboxTransaction({ kernel, work: async (transaction) => {
        await outbox.enqueueWithReceipt({ intent }, { transaction });
        const reader = new Database(filePath, { readonly: true });
        try { expect(reader.prepare('SELECT id FROM test_fenced_outbox').all()).toEqual([]); } finally { reader.close(); }
      } });
    } finally { await kernel.close(); }
    const reopened = open();
    try {
      const outbox = createSqlFencedOutbox({ kernel: reopened, table, createId: randomUUID });
      expect((await outbox.claimReady(claimInput)).map(row => row.event)).toEqual([event]);
    } finally { await reopened.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
