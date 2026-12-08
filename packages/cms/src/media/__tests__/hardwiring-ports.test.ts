import { expect, it } from 'vitest';
import { createEntryLockState, withEntryLock } from '../../widgets/concurrency.js';

// hwb widgets: deleting a predecessor's newer tail would allow a third caller to overlap the second.
it('serializes waiters, keeps their tail until completion, and prunes failed and idle keys', async () => {
  const locks = createEntryLockState({});
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const order: number[] = [];
  const first = withEntryLock({ key: 'entry', fn: async () => { order.push(1); await gate; } }, { locks });
  const second = withEntryLock({ key: 'entry', fn: async () => { order.push(2); throw new Error('write failed'); } }, { locks });
  const failure = expect(second).rejects.toThrow('write failed');
  const third = withEntryLock({ key: 'entry', fn: async () => { order.push(3); return 'done'; } }, { locks });
  await Promise.resolve();
  expect(order).toEqual([1]);
  expect(locks.size).toBe(1);
  release(); await first; await failure;
  expect(await third).toBe('done');
  expect(order).toEqual([1, 2, 3]);
  expect(locks.size).toBe(0);
});
