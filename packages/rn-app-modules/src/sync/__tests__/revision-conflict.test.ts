import { describe, expect, it } from 'vitest';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { note } from './support.js';

describe('two writes against one revision', () => {
  it('keeps a newer edit visible when an earlier push finishes late', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });
    fixture.barrier.arm('local.applyPush');
    const pushing = fixture.client.push();
    await fixture.barrier.whenSuspended();
    const edit = await fixture.client.write({ id: 'note-1', value: note({ title: 'second' }) });
    fixture.barrier.release();
    await pushing;
    expect(await fixture.client.get({ id: 'note-1' })).toEqual(edit.record);
    expect((await fixture.client.status()).pending).toBe(1);
  });

  it('chains overlapping implicit bases while capturing both edits immediately', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    fixture.barrier.arm('local.commitWrite');
    const first = fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });
    await fixture.barrier.whenSuspended();
    const input = { title: 'second', body: '' };
    const second = fixture.client.write({ id: 'note-1', value: input });
    input.title = 'changed';
    fixture.barrier.release();
    await first;
    expect((await second).record).toMatchObject({ revision: 2, value: { title: 'second' } });
    expect((await fixture.client.push()).results.map(result => result.status)).toEqual(['applied', 'applied']);
  });

  it('queues a second edit on the same base and yields a typed server conflict', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();

    // Both edits are made against the same base (0) before anything is pushed.
    const first = await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }), baseRevision: 0 });
    const second = await fixture.client.write({ id: 'note-1', value: note({ title: 'second' }), baseRevision: 0 });
    expect(second.record.revision).toBe(2);

    const pushed = await fixture.client.push();
    expect(pushed.results.map(result => result.status)).toEqual(['applied', 'conflict']);
    // The conflict names the two revisions and exposes the server's winning record.
    expect(pushed.results[1]).toMatchObject({ mutationId: second.mutationId, record: { revision: 1 } });
    expect(pushed.results[1]!.message).toContain('base 0 is not the server revision 1');

    // The pending edit is preserved, not silently dropped.
    const queue = await fixture.local.listQueue({ scope: fixture.scope });
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ mutationId: second.mutationId, status: 'conflict' });
    // The local head follows the server's winning record, so a resolve can be based on it.
    expect(await fixture.client.get({ id: 'note-1' })).toMatchObject({ revision: 1, value: { title: 'first' } });
  });

  it('refuses a base ahead of the optimistic head before any write', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });
    await expect(
      fixture.client.write({ id: 'note-1', value: note({ title: 'second' }), baseRevision: 5 }),
    ).rejects.toThrow(/ahead of the local revision/);
  });
});
