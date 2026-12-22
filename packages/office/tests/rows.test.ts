import { describe, expect, it } from 'vitest';
import { createMemoryUnitOfWork, testRevisionedStoreConformance } from '../src/testing.js';
import type { OfficeRef } from '../src/storage.js';

testRevisionedStoreConformance({ describe, expect, it }, createMemoryUnitOfWork);

it('deletes a row and its history only at the current revision', async () => {
  const docs = createMemoryUnitOfWork<{ doc: string }>().store('doc');
  const ref = 'gone' as OfficeRef<'doc'>;
  await docs.transact(async tx => {
    await tx.create(ref, 'text');
    await tx.appendHistory(ref, { revision: 1, snapshot: 'text' });
  });
  await expect(docs.transact(tx => tx.delete!(ref, 2))).rejects.toMatchObject({ code: 'stale-revision' });
  await docs.transact(tx => tx.delete!(ref, 1));
  await expect(docs.read(ref)).resolves.toBeUndefined();
  await expect(docs.transact(tx => tx.readHistory(ref))).resolves.toEqual([]);
});
