import type {
  OfficeRef, OfficeUnitOfWork, RevisionedStore, RevisionedTransaction, SourceRef,
} from '../storage.js';
import type { OfficeConformanceRunner } from './runner.js';

type Rows = { doc: { title: string }; source: string };

export interface RevisionedStoreConformanceFixture extends OfficeUnitOfWork<Rows> {
  store<Entity extends keyof Rows>(entity: Entity): RevisionedStore<Rows[Entity], OfficeRef<Entity>>;
}

const doc = 'doc-one' as OfficeRef<'doc'>;
const source = 'source-one' as SourceRef;

type CreateUnitOfWork = () => RevisionedStoreConformanceFixture | Promise<RevisionedStoreConformanceFixture>;

async function loadFixture(createUnitOfWork: CreateUnitOfWork) {
  const work = await createUnitOfWork();
  return { work, docs: work.store('doc'), sources: work.store('source') };
}

type CreateFixture = () => ReturnType<typeof loadFixture>;

function testRowOperations({ expect, it }: OfficeConformanceRunner, fixture: CreateFixture): void {
  it('serializes concurrent compare-and-swap writes and codes the stale revision', async () => {
    const { docs } = await fixture();
    await docs.transact(tx => tx.create(doc, { title: 'initial' }));
    const first = docs.transact(tx => tx.compareAndSwap(doc, 1, { title: 'first' }));
    const second = docs.transact(tx => tx.compareAndSwap(doc, 1, { title: 'second' }));
    await expect(second).rejects.toMatchObject({
      code: 'stale-revision',
      message: 'Office record "doc-one" expected revision 1, found 2.',
    });
    await expect(first).resolves.toMatchObject({ revision: 2, row: { title: 'first' } });
    await expect(docs.read(doc)).resolves.toEqual(await first);
  });

  it('commits history with the row and snapshots values at both boundaries', async () => {
    const { docs } = await fixture();
    const row = { title: 'saved' };
    await docs.transact(async tx => {
      const created = await tx.create(doc, row);
      const append = tx.appendHistory(doc, { revision: created.revision, snapshot: row });
      row.title = 'external mutation';
      await append;
      const changed = await tx.compareAndSwap(doc, 1, { title: 'second' });
      await tx.appendHistory(doc, { revision: changed.revision, snapshot: changed.row });
    });
    const history = await docs.transact(tx => tx.readHistory(doc));
    expect(history).toEqual([
      { revision: 1, snapshot: { title: 'saved' } },
      { revision: 2, snapshot: { title: 'second' } },
    ]);
    history.pop();
    await expect(docs.transact(tx => tx.readHistory(doc))).resolves.toHaveLength(2);
    const saved = await docs.read(doc);
    saved!.row.title = 'mutated read';
    await expect(docs.read(doc)).resolves.toMatchObject({ row: { title: 'second' } });
  });

  it('keeps tombstones out of default lists and restores with a new revision', async () => {
    const { docs } = await fixture();
    await docs.transact(tx => tx.create(doc, { title: 'saved' }));
    const trashed = await docs.transact(tx => tx.setTrash(doc, 1, true));
    expect(trashed).toEqual({ ref: doc, revision: 2, trashed: true, row: { title: 'saved' } });
    await expect(docs.list({})).resolves.toEqual({ items: [] });
    await expect(docs.list({ includeTrashed: true })).resolves.toEqual({ items: [trashed] });
    await expect(docs.transact(tx => tx.setTrash(doc, 1, false))).rejects.toMatchObject({
      code: 'stale-revision',
    });
    const restored = await docs.transact(tx => tx.setTrash(doc, 2, false));
    expect(restored).toEqual({ ...trashed, revision: 3, trashed: false });
    await expect(docs.list({})).resolves.toEqual({ items: [restored] });
  });

  it('paginates by an opaque ref using the same order as the cursor', async () => {
    const { docs } = await fixture();
    const earlier = 'Doc-two' as OfficeRef<'doc'>;
    await docs.transact(async tx => {
      await tx.create(doc, { title: 'later' });
      await tx.create(earlier, { title: 'earlier' });
    });
    const first = await docs.list({ limit: 1 });
    expect(first.items.map(item => item.ref)).toEqual([earlier]);
    expect(first.next).toBe(earlier);
    const second = await docs.list({ after: earlier, limit: 1 });
    expect(second.items.map(item => item.ref)).toEqual([doc]);
    expect(second.next).toBeUndefined();
  });
}

function testTransactionBoundaries({ expect, it }: OfficeConformanceRunner, fixture: CreateFixture): void {
  it('rolls back row, history and source writeback together and allows a retry', async () => {
    const { work, docs, sources } = await fixture();
    await sources.transact(tx => tx.create(source, 'initial notes'));
    const cause = new Error('simulated write failure');
    const edit = (fail: boolean) => work.transact(async tx => {
      const docsInTx = tx.store('doc');
      const saved = await docsInTx.create(doc, { title: 'saved' });
      await docsInTx.appendHistory(doc, { revision: saved.revision, snapshot: saved.row });
      await tx.store('source').compareAndSwap(source, 1, 'updated notes');
      // Fail after each participant has written to exercise rollback across the entire unit of work.
      if (fail) throw cause;
    });
    await expect(edit(true)).rejects.toMatchObject({
      code: 'transaction-failed',
      message: 'Office transaction rolled back. simulated write failure',
      cause,
    });
    await expect(docs.read(doc)).resolves.toBeUndefined();
    await expect(docs.transact(tx => tx.readHistory(doc))).resolves.toEqual([]);
    await expect(sources.read(source)).resolves.toMatchObject({ revision: 1, row: 'initial notes' });

    await edit(false);
    await expect(docs.read(doc)).resolves.toMatchObject({ revision: 1, row: { title: 'saved' } });
    await expect(docs.transact(tx => tx.readHistory(doc))).resolves.toEqual([
      { revision: 1, snapshot: { title: 'saved' } },
    ]);
    await expect(sources.read(source)).resolves.toMatchObject({ revision: 2, row: 'updated notes' });
  });

  it('closes transaction handles after commit', async () => {
    const { docs } = await fixture();
    const retained: RevisionedTransaction<{ title: string }, typeof doc> = await docs.transact(async tx => {
      await tx.create(doc, { title: 'saved' });
      return tx;
    });
    await expect(retained.compareAndSwap(doc, 1, { title: 'late write' })).rejects.toMatchObject({
      code: 'transaction-closed',
    });
    await expect(docs.read(doc)).resolves.toMatchObject({ revision: 1, row: { title: 'saved' } });
  });
}

export function testRevisionedStoreConformance(
  runner: OfficeConformanceRunner,
  createUnitOfWork: CreateUnitOfWork,
): void {
  const fixture = () => loadFixture(createUnitOfWork);
  runner.describe('revisioned storage', () => {
    testRowOperations(runner, fixture);
    testTransactionBoundaries(runner, fixture);
  });
}
