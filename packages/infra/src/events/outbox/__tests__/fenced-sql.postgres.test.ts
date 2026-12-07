import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { openPostgresKernel } from '@jini-ai/db/kernel/postgres';
import { migrate } from '@jini-ai/db/migrate';
import { sql } from 'kysely';
import pg from 'pg';
import { expect, it } from 'vitest';
import { sqlMigrations, sqlStore } from './fenced-sql-fixtures.js';
import { deferredValue } from './fenced-fixtures.js';
import { NOW } from './fixtures.js';

const connectionString = process.env.JINI_OUTBOX_POSTGRES_URL;
const table = 'fenced_' + randomUUID().replaceAll('-', '');
const ledgerTable = table + '_m';
const claimInput = { scope: 'concurrent', nowIso: NOW, batchSize: 1, claimLeaseMs: 1_000 };

async function awaitBlockedSession(observer: pg.Client, pid: number): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const blocked = await observer.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'", [pid]);
    if (blocked.rowCount === 1) return;
    await setTimeout(20);
  }
  throw new Error('the competing Postgres session never waited on the first transaction');
}

/** Use two real backends. A single-connection kernel would serialize the race without an advisory lock. */
it.skipIf(!connectionString)('fences simultaneous claims through independent PostgreSQL sessions', { timeout: 15_000 }, async () => {
  const config = { pg, connectionString: connectionString! };
  const first = openPostgresKernel<unknown>(config, { max: 1 });
  const second = openPostgresKernel<unknown>(config, { max: 1 });
  const observer = new pg.Client({ connectionString });
  try {
    await observer.connect();
    await migrate({ kernel: first, ledgerTable, steps: sqlMigrations(table) });
    const storeA = sqlStore(first, table);
    const storeB = sqlStore(second, table);
    await storeA.enqueueWithReceipt({ intent: { scope: claimInput.scope, idempotencyKey: 'one', requestDigest: 'one', event: {} } });
    const [a] = await first.query<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
    const [b] = await second.query<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
    expect(a?.pid).not.toBe(b?.pid);
    await contestClaim({ first, storeA, storeB, observer, secondPid: b!.pid });
  } finally {
    try { await observer.query(`DROP TABLE IF EXISTS "${table}", "${ledgerTable}"`); }
    finally { await Promise.all([observer.end(), first.close(), second.close()]); }
  }
});

type Kernel = ReturnType<typeof openPostgresKernel<unknown>>;
type Store = ReturnType<typeof sqlStore>;
async function contestClaim({ first, storeA, storeB, observer, secondPid }: {
  first: Kernel; storeA: Store; storeB: Store; observer: pg.Client; secondPid: number;
}): Promise<void> {
  const updated = deferredValue<void>();
  const release = deferredValue<void>();
  const run = first.run.bind(first);
  first.run = work => run(async db => {
    const result = await work(db);
    updated.resolve();
    // Hold the first update uncommitted while the other backend reaches its lock.
    await release.promise;
    return result;
  });
  const firstClaim = storeA.claimReady(claimInput);
  void firstClaim.catch(updated.reject);
  let secondClaim: ReturnType<Store['claimReady']> | undefined;
  try {
    await updated.promise;
    secondClaim = storeB.claimReady(claimInput);
    void secondClaim.catch(() => {});
    await awaitBlockedSession(observer, secondPid);
  } finally {
    release.resolve();
    await Promise.allSettled([firstClaim, secondClaim]);
  }
  expect(await firstClaim).toHaveLength(1);
  expect(await secondClaim).toEqual([]);
}
