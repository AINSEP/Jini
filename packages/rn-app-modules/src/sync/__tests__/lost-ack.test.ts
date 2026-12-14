import { describe, expect, it } from 'vitest';
import { syncMutationFingerprint } from '../core/fingerprint.js';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { note } from './support.js';

describe('lost push acknowledgment', () => {
  it('preserves both edits when the ack is lost and a second edit is queued', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const first = await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });

    // The push reaches the server but its answer never comes back: the local commit is discarded.
    fixture.faults.failOnce('local.applyPush.beforeCursor');
    await expect(fixture.client.push()).rejects.toThrow();

    // First edit is dispatched and frozen, second edit is a fresh mutation with a new id.
    const second = await fixture.client.write({ id: 'note-1', value: note({ title: 'second' }) });
    expect(second.mutationId).not.toBe(first.mutationId);

    fixture.faults.clear();
    const pushed = await fixture.client.push();
    // First is a duplicate replay, second applies on top of it; neither is lost.
    expect(pushed.results.map(result => result.status)).toEqual(['duplicate', 'applied']);
    expect(pushed.discarded).toBe(false);

    const pulled = await fixture.client.pull();
    expect(pulled.discarded).toBe(false);
    const head = await fixture.client.get({ id: 'note-1' });
    expect(head).toMatchObject({ revision: 2, value: { title: 'second' }, deleted: false });
    // The queue drains only when both mutations are settled.
    expect(await fixture.local.listQueue({ scope: fixture.scope })).toEqual([]);
  });

  it('keeps the queued and server payloads when the caller mutates its object', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();
    const input: { title: string; body: string } = { title: 'original', body: 'body' };

    const written = await fixture.client.write({ id: 'note-1', value: input });
    input.title = 'mutated after write';
    const queuedAfterWrite = await fixture.local.listQueue({ scope: fixture.scope });
    expect(queuedAfterWrite[0]?.value).toEqual({ title: 'original', body: 'body' });
    expect(written.record.value).toEqual({ title: 'original', body: 'body' });
    const storedAfterWrite = queuedAfterWrite[0]!;
    expect(storedAfterWrite.fingerprint).toBe(syncMutationFingerprint({ value: storedAfterWrite.value }));

    const dispatched = await fixture.local.markDispatched({ grant, mutationId: written.mutationId });
    expect(dispatched.value).toEqual({ title: 'original', body: 'body' });
    input.title = 'mutated after dispatch';
    const queuedAfterDispatch = await fixture.local.listQueue({ scope: fixture.scope });
    expect(queuedAfterDispatch[0]?.value).toEqual({ title: 'original', body: 'body' });

    await fixture.client.push();
    input.title = 'mutated after push';
    const snapshot = await fixture.server.snapshot({ grant });
    expect(snapshot.records[0]?.value).toEqual({ title: 'original', body: 'body' });
  });

  it('deep-snapshots a nested payload so a later caller mutation cannot rewrite it', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const input: { title: string; body: string; meta: { body: string } } = {
      title: 'nested', body: 'flat', meta: { body: 'inner' },
    };

    await fixture.client.write({ id: 'note-1', value: input });
    input.meta.body = 'mutated nested';
    const queued = await fixture.local.listQueue({ scope: fixture.scope });
    expect(queued[0]?.value).toEqual({ title: 'nested', body: 'flat', meta: { body: 'inner' } });
  });
});
