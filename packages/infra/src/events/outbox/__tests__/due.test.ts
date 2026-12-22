import Database from 'better-sqlite3';
import { openMemorySqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { migrate } from '@jini-ai/db/migrate';
import { describe, expect, it, vi } from 'vitest';

import { checkOutboxDue, fencedDueQueue, InMemoryFencedOutbox, toEnqueueOnlyOutbox } from '../index.js';
import { NOW } from './fixtures.js';
import { sqlMigrations, sqlStore } from './fenced-sql-fixtures.js';

const EARLIER = new Date(Date.parse(NOW) - 1_000).toISOString();
const LATER = new Date(Date.parse(NOW) + 1_000).toISOString();
const at = (time: string | null) => ({ nextDueAt: async () => time });
const intent = (scope: string) => ({ scope, event: { id: scope }, idempotencyKey: 'key', requestDigest: 'digest' });
const claim = (scope: string) => ({ scope, nowIso: NOW, batchSize: 1, claimLeaseMs: 1_000 });

describe('checkOutboxDue', () => {
  it('reports the earliest time across queues and whether it has arrived', async () => {
    await expect(checkOutboxDue({ queues: [at(LATER), at(null), at(EARLIER)], nowIso: NOW })).resolves.toEqual({ due: true, nextDueAt: EARLIER });
    await expect(checkOutboxDue({ queues: [at(LATER)], nowIso: NOW })).resolves.toEqual({ due: false, nextDueAt: LATER });
    await expect(checkOutboxDue({ queues: [at(null)], nowIso: NOW })).resolves.toEqual({ due: false, nextDueAt: null });
  });

  it('says due when a queue cannot answer, so the host keeps polling', async () => {
    await expect(checkOutboxDue({ queues: [at(LATER), {}], nowIso: NOW })).resolves.toEqual({ due: true, nextDueAt: LATER });
  });

  it('passes a read failure on', async () => {
    const queue = { nextDueAt: vi.fn().mockRejectedValue(new Error('database is locked')) };
    await expect(checkOutboxDue({ queues: [queue], nowIso: NOW })).rejects.toThrow('database is locked');
  });

  it('leaves nothing due for a process that only enqueues', async () => {
    const view = toEnqueueOnlyOutbox({ outbox: { enqueue: vi.fn(), claimPending: vi.fn(), markDelivered: vi.fn(), markFailed: vi.fn() } });
    await expect(checkOutboxDue({ queues: [view], nowIso: NOW })).resolves.toEqual({ due: false, nextDueAt: null });
  });

  it('falls back to due for a fenced store without the read', async () => {
    const outbox = new InMemoryFencedOutbox();
    const queue = fencedDueQueue({ outbox: Object.assign(outbox, { nextDueAt: undefined }), scopes: ['a'] });
    await expect(checkOutboxDue({ queues: [queue], nowIso: NOW })).resolves.toEqual({ due: true, nextDueAt: null });
  });
});

async function sqliteOutbox() {
  const kernel = openMemorySqliteKernel({ open: (path, options) => new Database(path, options) });
  await migrate({ kernel, steps: sqlMigrations('due_outbox'), ledgerTable: 'due_migrations' });
  return { outbox: sqlStore<{ id: string }>(kernel, 'due_outbox'), close: () => kernel.close() };
}

describe.each([
  ['in-memory', async () => ({ outbox: new InMemoryFencedOutbox<{ id: string }>(), close: async () => {} })],
  ['sqlite', sqliteOutbox],
])('fenced nextDueAt (%s)', (_name, open) => {
  it('covers ready rows and lease expiry, only in the asked scopes', async () => {
    const { outbox, close } = await open();
    const nextDueAt = (scopes: string[]) => outbox.nextDueAt!({ scopes });
    await expect(nextDueAt(['a', 'b'])).resolves.toBeNull();
    await outbox.enqueueWithReceipt({ intent: intent('a') });
    await expect(nextDueAt(['b'])).resolves.toBeNull();
    await expect(nextDueAt([])).resolves.toBeNull();
    expect(await nextDueAt(['b', 'a'])).not.toBeNull();

    const [claimed] = await outbox.claimReady(claim('a'));
    await expect(nextDueAt(['a'])).resolves.toBe(claimed!.leaseExpiresAt);

    await outbox.complete({ id: claimed!.id, scope: 'a', claimToken: claimed!.claimToken, nowIso: NOW,
      completion: { status: 'pending', nextAttemptAt: LATER } });
    await expect(nextDueAt(['a'])).resolves.toBe(LATER);
    await outbox.cancel({ id: claimed!.id, scope: 'a' });
    await expect(nextDueAt(['a'])).resolves.toBeNull();
    await close();
  });
});
