import { describe, expect, it } from 'vitest';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { InjectedFault } from '../testing/faults.js';
import { note } from './support.js';

async function failure(operation: Promise<unknown>): Promise<Error> {
  try {
    await operation;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the operation to fail');
}

describe('local commit rollback', () => {
  it('writes neither the record nor the queue entry when the record checkpoint faults', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    fixture.faults.failOnce('local.commitWrite.record');

    const error = await failure(fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) }));
    expect(error).toBeInstanceOf(InjectedFault);

    expect(await fixture.client.get({ id: 'note-1' })).toBeNull();
    expect(await fixture.local.listQueue({ scope: fixture.scope })).toEqual([]);
  });

  it('writes neither the record nor the queue entry when the queue checkpoint faults', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    fixture.faults.failOnce('local.commitWrite.queue');

    const error = await failure(fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) }));
    expect(error).toBeInstanceOf(InjectedFault);

    // Both parts roll back together: no head without a queue entry, no queue entry without a head.
    expect(await fixture.client.get({ id: 'note-1' })).toBeNull();
    expect(await fixture.local.listQueue({ scope: fixture.scope })).toEqual([]);
    expect(await fixture.client.status()).toMatchObject({ pending: 0 });
  });

  it('commits the record and the queue entry together on success', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const result = await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });

    expect(result.status).toBe('pending');
    expect(result.record).toMatchObject({ id: 'note-1', revision: 1, deleted: false });
    const queue = await fixture.local.listQueue({ scope: fixture.scope });
    expect(queue.map(entry => entry.mutationId)).toEqual([result.mutationId]);
    expect(queue[0]).toMatchObject({ id: 'note-1', baseRevision: 0, dispatched: false });
  });
});
