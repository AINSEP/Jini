import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { PGlite } from '@electric-sql/pglite';
import { withOwnedKernelTransaction, type KyselyKernel } from '@jini-ai/db/kernel';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';
import { openMemorySqliteKernel, openSqliteFileKernel, sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { executeDdl, migrate, sourceChecksum } from '@jini-ai/db/migrate';
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fencedOutboxConformance, processFencedOutbox, type EnqueueIntent, type FencedConformanceSubject } from '../index.js';
import { createSqlFencedOutbox, createSqlFencedOutboxAttemptJournalMigration, createSqlFencedOutboxRetention, type SqlFencedOutboxTransaction, withSqlFencedOutboxTransaction } from '../sql/index.js';
import { outboxRequestDigest } from '../request-digest.js';
import { deferredValue } from './fenced-fixtures.js';
import { NOW, row, type TestEvent } from './fixtures.js';
import { sqlMigrations, sqlStore } from './fenced-sql-fixtures.js';

const table = 'test_fenced_outbox';
const migrationOptions = { ledgerTable: 'test_fenced_migrations' };
const migrations = sqlMigrations(table);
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
    const db = await kernel.run(handle => handle);
    ready.resolve({ transaction, recordIntent: async ({ key }) => { await sql`INSERT INTO host_intent (intent_key) VALUES (${key})`.execute(db); } });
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
  const outbox = sqlStore<typeof event>(kernel, table);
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

  it('purges only the selected disposable scope after a terminal delivery ages out', { timeout: 15_000 }, async () => {
    const kernel = await openDb(dialect);
    const outbox = sqlStore<typeof event>(kernel, table);
    const retention = createSqlFencedOutboxRetention({
      kernel, disposableTable: table, scope: intent.scope,
      runOwnedTransaction: work => withOwnedKernelTransaction({ kernel, work }),
    });
    await outbox.enqueueWithReceipt({ intent });
    const [claim] = await outbox.claimReady(claimInput);
    expect(await outbox.beginDispatch({ ...claim!, nowIso: NOW })).toBe(true);
    expect(await outbox.complete({ ...claim!, nowIso: NOW, completion: { status: 'delivered' } })).toBe(true);
    await outbox.enqueueWithReceipt({ intent: { ...intent, idempotencyKey: 'pending' } });
    const before = Date.parse(NOW) + 2_000;
    expect(await retention.purgeTerminal({ before, dryRun: true })).toBe(1);
    expect(await retention.purgeTerminal({ before: Date.parse(NOW) })).toBe(0);
    expect(await retention.purgeTerminal({ before })).toBe(1);
    expect(await retention.purgeTerminal({ before })).toBe(0);
    expect((await outbox.claimReady(claimInput)).map(row => row.idempotencyKey)).toEqual(['pending']);
  });

  it('selects due scopes by earliest availability without leasing or rescheduling a replay', { timeout: 15_000 }, async () => {
    const outbox = sqlStore<typeof event>(await openDb(dialect), table);
    const future = new Date(Date.parse(NOW) + 1_000).toISOString();
    await outbox.enqueueWithReceipt({ intent: { ...intent, scope: 'future', availableAt: future } });
    await outbox.enqueueWithReceipt({ intent: { ...intent, scope: 'later', availableAt: NOW } });
    await outbox.enqueueWithReceipt({ intent: { ...intent, scope: 'earlier' } });
    expect(await outbox.enqueueWithReceipt({ intent: { ...intent, scope: 'future', availableAt: NOW } })).toEqual({ status: 'existing' });
    expect(await outbox.listDueScopes({ nowIso: NOW, limit: 3 })).toEqual(['earlier', 'later']);
    expect(await outbox.claimReady({ ...claimInput, scope: 'future' })).toEqual([]);
    expect(await outbox.listDueScopes({ nowIso: future, limit: 3 })).toEqual(['earlier', 'later', 'future']);
    expect(await outbox.listDueScopes({ nowIso: future, limit: 1 })).toEqual(['earlier']);
  });

  it('journals the accepted claim and dispatch recovery in the same transaction', { timeout: 15_000 }, async () => {
    const kernel = await openDb(dialect);
    const journalMigration = createSqlFencedOutboxAttemptJournalMigration({ table, executeDdl, sourceChecksum });
    const outbox = createSqlFencedOutbox<typeof event>({
      kernel, table, journalAttempts: true, expiredLeaseRecovery: 'manual',
      createId: (() => { let counter = 0; return () => `token-${++counter}`; })(),
      runOwnedTransaction: work => withOwnedKernelTransaction({ kernel, work }),
    });
    await outbox.enqueueWithReceipt({ intent });
    // Missing journal storage must leave the original row pending with its original attempt count.
    await expect(outbox.claimReady(claimInput)).rejects.toThrow(/test_fenced_outbox_attempts/);
    await migrate({ kernel, steps: [...migrations, journalMigration], ...migrationOptions });
    const [claim] = await outbox.claimReady(claimInput);
    expect(claim?.attempts).toBe(1);
    if (!claim) throw new Error('expected a claimed row');
    expect(await outbox.beginDispatch({ ...claim, nowIso: NOW })).toBe(true);
    const expired = { scope: intent.scope, limit: 1, nowIso: claim.leaseExpiresAt };
    expect(await outbox.recoverExpired(expired)).toBe(0);
    if (!outbox.nextDueAt) throw new Error('expected a due-time reader');
    expect(await outbox.nextDueAt({ scopes: [intent.scope] })).toBeNull();
    expect(await outbox.recoverExpiredLeases(expired)).toBe(1);
    expect(await outbox.complete({ ...claim, nowIso: expired.nowIso, completion: { status: 'delivered' } })).toBe(false);
    const history = await kernel.query(sql`SELECT attempt, claim_token, from_status, to_status
      FROM test_fenced_outbox_attempts ORDER BY from_status DESC`);
    expect(history).toEqual([
      { attempt: 1, claim_token: claim.claimToken, from_status: 'pending', to_status: 'leased' },
      { attempt: 1, claim_token: claim.claimToken, from_status: 'leased', to_status: 'dispatching' },
      { attempt: 1, claim_token: claim.claimToken, from_status: 'dispatching', to_status: 'uncertain' },
    ]);
  });

  it('stores an event-derived digest and replays legacy rows without trusting the caller digest', { timeout: 15_000 }, async () => {
    const kernel = await openDb(dialect);
    const outbox = sqlStore<typeof event>(kernel, table);
    const storedDigest = () => kernel.query(sql<{ request_digest: string }>`SELECT request_digest FROM ${sql.table(table)}`);
    expect(await outbox.enqueueWithReceipt({ intent })).toEqual({ status: 'inserted' });
    expect(await storedDigest()).toEqual([{ request_digest: outboxRequestDigest({ request: event }) }]);
    const replay = { intent: { ...intent, requestDigest: 'different-caller-digest' } };
    expect(await outbox.enqueueWithReceipt(replay)).toEqual({ status: 'existing' });
    await kernel.execute(sql`UPDATE ${sql.table(table)} SET request_digest = ${'legacy-caller-digest'}`);
    expect(await outbox.enqueueWithReceipt(replay)).toEqual({ status: 'existing' });
  });

  it('requires the stored operation and payload to match even when the digest is reused', { timeout: 15_000 }, async () => {
    const outbox = sqlStore<typeof event>(await openDb(dialect), table);
    expect(await outbox.enqueueWithReceipt({ intent })).toEqual({ status: 'inserted' });
    expect(await outbox.enqueueWithReceipt({ intent: { ...intent, event: { payload: { enabled: true }, operation: 'activate' } } }))
      .toEqual({ status: 'existing' });
    for (const event of [{ operation: 'activate', payload: { enabled: false } }, { operation: 'deactivate', payload: { enabled: true } }]) {
      expect(await outbox.enqueueWithReceipt({ intent: { ...intent, event } }))
        .toEqual({ status: 'conflict', reason: 'request-digest-mismatch' });
    }
    expect((await outbox.claimReady(claimInput)).map(claim => claim.event)).toEqual([event]);
  });

  it('uses migration history and gives disjoint batches on one kernel', { timeout: 15_000 }, async () => {
    const kernel = await openDb(dialect);
    const report = await migrate({ kernel, steps: migrations, ...migrationOptions });
    expect(report.applied).toEqual([]);
    expect(report.alreadyApplied).toEqual(['0000_fenced_outbox', '0001_fenced_outbox_uncertainty']);
    const outbox = sqlStore<typeof event>(kernel, table);
    await Promise.all(Array.from({ length: 8 }, (_, i) => outbox.enqueueWithReceipt({ intent: { ...intent, idempotencyKey: `key-${i}` } })));
    const claims = (await Promise.all([outbox.claimReady(claimInput), outbox.claimReady(claimInput), outbox.claimReady(claimInput)])).flat();
    expect(claims).toHaveLength(8);
    expect(new Set(claims.map(row => row.id)).size).toBe(8);
    expect(claims.every(row => row.attempts === 1)).toBe(true);
  });

  it('refuses a settled transaction and an implicit ambient enlistment', { timeout: 15_000 }, async () => {
    const kernel = await openDb(dialect);
    const outbox = sqlStore<typeof event>(kernel, table);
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
      const outbox = sqlStore(kernel, table);
      await withSqlFencedOutboxTransaction({ kernel, work: async (transaction) => {
        await outbox.enqueueWithReceipt({ intent }, { transaction });
        const reader = new Database(filePath, { readonly: true });
        try { expect(reader.prepare('SELECT id FROM test_fenced_outbox').all()).toEqual([]); } finally { reader.close(); }
      } });
    } finally { await kernel.close(); }
    const reopened = open();
    try {
      const outbox = sqlStore(reopened, table);
      expect((await outbox.claimReady(claimInput)).map(row => row.event)).toEqual([event]);
    } finally { await reopened.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});


it('refuses to dispatch under a host SQLite transaction whose rollback would undo the fence', async () => {
  const client = new Database(':memory:');
  try {
    const kernel = sqliteKernel<unknown>({ source: client });
    await migrate({ kernel, steps: migrations, ...migrationOptions });
    const outbox = sqlStore<TestEvent>(kernel, table);
    await outbox.enqueueWithReceipt({ intent: { ...intent, event: row().event } });
    const dispatch = vi.fn(async () => ({ kind: 'delivered' as const }));
    const args = { outbox, scope: intent.scope, clock: { nowMs: () => Date.parse(NOW) }, dispatch,
      authorize: async () => true, scheduler: { schedule: () => ({ cancel() {} }) }, random: () => 0, logger: { error: vi.fn() } };
    client.exec('BEGIN IMMEDIATE');
    try {
      expect(kernel.inTransaction()).toBe(false);
      await expect(processFencedOutbox(args)).rejects.toThrow(/owned transaction/);
    } finally { client.exec('ROLLBACK'); }
    expect(await processFencedOutbox(args)).toBe(1);
    expect(await processFencedOutbox(args)).toBe(0);
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally { client.close(); }
});

it('uses the captured enqueue handle without re-entering the kernel per write', async () => {
  const kernel = await openDb('sqlite');
  const outbox = sqlStore(kernel, table);
  const run = vi.spyOn(kernel, 'run');
  const host = await beginOn(kernel);
  try {
    const calls = run.mock.calls.length;
    expect(await outbox.enqueueWithReceipt({ intent }, { transaction: host.transaction })).toEqual({ status: 'inserted' });
    expect(run.mock.calls).toHaveLength(calls);
  } finally { await host.rollback(); }
});
