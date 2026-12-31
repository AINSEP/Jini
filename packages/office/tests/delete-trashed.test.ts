import { expect, test, vi } from 'vitest';
import { createMemoryUnitOfWork } from '../src/memory/rows.js';
import { deleteTrashedRow, type OfficeRef } from '../src/storage.js';

async function fixture() {
  const store = createMemoryUnitOfWork<{ notes: string }>().store('notes');
  const ref = 'note' as OfficeRef<'notes'>;
  await store.transact(async tx => {
    await tx.create(ref, 'draft');
    await tx.appendHistory(ref, { revision: 1, snapshot: 'draft' });
    await tx.setTrash(ref, 1, true);
  });
  return { store, ref, expectedRevision: 2 };
}

test('only an explicit host confirmation removes the trashed row and history', async () => {
  const input = await fixture();
  await expect(deleteTrashedRow(input)).rejects.toMatchObject({ code: 'missing-capability' });
  const confirm = vi.fn(async () => ({ confirmed: false }));
  await expect(deleteTrashedRow(input, { confirm })).rejects.toMatchObject({ code: 'cancelled' });
  expect(await input.store.transact(tx => tx.readHistory(input.ref))).toHaveLength(1);
  confirm.mockResolvedValue({ confirmed: true });
  await deleteTrashedRow(input, { confirm });
  expect(await input.store.read(input.ref)).toBeUndefined();
  expect(await input.store.transact(tx => tx.readHistory(input.ref))).toEqual([]);
});

test('checks trash and revision before confirmation and again after the wait', async () => {
  const input = await fixture();
  const confirm = vi.fn(async () => {
    await input.store.transact(tx => tx.setTrash(input.ref, 2, false));
    return { confirmed: true };
  });
  await expect(deleteTrashedRow({ ...input, expectedRevision: 1 }, { confirm })).rejects.toMatchObject({ code: 'stale-revision' });
  expect(confirm).not.toHaveBeenCalled();
  await expect(deleteTrashedRow(input, { confirm })).rejects.toMatchObject({ code: 'stale-revision' });
  await expect(deleteTrashedRow({ ...input, expectedRevision: 3 }, { confirm })).rejects.toMatchObject({ code: 'invalid-data' });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(await input.store.read(input.ref)).toMatchObject({ trashed: false });
});
