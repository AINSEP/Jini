import { expect, it } from 'vitest';
import { createMemoryPlugin } from './recall.js';
import { openTestSqlite } from './test-sqlite.js';

const DAY = 86_400_000;

it('moves expired inferences to trash and purges them after retention, preserving user facts and pins', () => {
  const db = openTestSqlite(':memory:');
  try {
    let now = 100 * DAY;
    const plugin = createMemoryPlugin({ db, now: () => now })!;
    const author = { createdBy: 'owner' };
    const make = (title: string, source: 'user' | 'inferred', pinned = false) =>
      plugin.store.save({ type: 'note', title, source, pinned }, author);
    const inferred = make('Inference', 'inferred');
    const pinned = make('Pinned', 'inferred', true);
    const user = make('User fact', 'user');
    db.exec('UPDATE mem_records SET updated_at = 0');
    expect(plugin.scheduledTidy().everyMs).toBe(DAY);
    expect(plugin.scheduledTidy().run().removed).toEqual([{ id: inferred.id, title: 'Inference', reason: 'unused' }]);
    expect(plugin.store.read(inferred, { includeDeleted: true }).deletedAt).toBe(now);
    now += 30 * DAY;
    expect(plugin.tidy.run().removed).toEqual([{ id: inferred.id, title: 'Inference', reason: 'trash-expired' }]);
    expect(plugin.store.list().map(row => row.id).sort()).toEqual([pinned.id, user.id].sort());
    expect(() => plugin.store.read(inferred, { includeDeleted: true })).toThrow('Memory record not found');
  } finally { db.close(); }
});

it('merges exact duplicates, enforces stored-byte caps, and reports content that is protected', () => {
  const db = openTestSqlite(':memory:');
  try {
    const plugin = createMemoryPlugin({ db })!;
    const author = { createdBy: 'owner' };
    const keep = plugin.store.save({ type: 'note', title: 'Duplicate', body: 'Same', source: 'user' }, author);
    const copy = plugin.store.save({ type: 'note', title: 'Duplicate', body: 'Same', source: 'inferred' }, author);
    plugin.store.markUsed(copy);
    expect(plugin.tidy.run().removed).toEqual([{ id: copy.id, title: 'Duplicate', reason: 'duplicate' }]);
    expect(plugin.store.read(keep).timesUsed).toBe(1);

    const protectedRow = plugin.store.save({ type: 'note', title: 'Protected', body: 'é'.repeat(800), source: 'user' }, author);
    const removable = plugin.store.save({ type: 'note', title: 'Removable', body: 'é'.repeat(800), source: 'inferred' }, author);
    plugin.settings.update({ tableBytes: 1024 });
    const report = plugin.tidy.run();
    expect(report.removed).toContainEqual({ id: removable.id, title: 'Removable', reason: 'table-cap' });
    expect(report.capped).toContainEqual({ table: 'mem_records', bytes: expect.any(Number), rows: 2 });
    expect(report.capped.find(entry => entry.table === 'mem_records')!.bytes).toBeGreaterThan(1600);
    expect(plugin.store.read(protectedRow).title).toBe('Protected');
    expect(plugin.tidy.lastReport()).toEqual(report);
  } finally { db.close(); }
});
