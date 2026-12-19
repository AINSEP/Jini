import { describe, expect, it } from 'vitest';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { SyncScopeDeniedError } from '../core/errors.js';
import { note, queuedMutation } from './support.js';

describe('blocked scope', () => {
  it('writes nothing when the grant was revoked before a local commit', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();
    fixture.authorization.revoke({ scope: fixture.scope });

    await expect(fixture.local.commitWrite({
      grant,
      record: { id: 'note-1', value: note({ title: 'x' }), revision: 1, deleted: false },
      mutation: {
        mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch, id: 'note-1',
        value: note({ title: 'x' }), baseRevision: 0, fingerprint: '{"body":"","title":"x"}',
        dispatched: false, status: 'pending', message: null,
      },
    })).rejects.toBeInstanceOf(SyncScopeDeniedError);

    expect(await fixture.local.listRecords({ scope: fixture.scope })).toEqual([]);
    expect(await fixture.local.listQueue({ scope: fixture.scope })).toEqual([]);
  });

  it('writes nothing to the server when the grant was revoked before a push', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();
    fixture.authorization.revoke({ scope: fixture.scope });

    await expect(fixture.server.push({
      grant,
      mutations: [{
        mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch, id: 'note-1',
        value: note({ title: 'x' }), baseRevision: 0, fingerprint: '{"body":"","title":"x"}',
        dispatched: true, status: 'pending', message: null,
      }],
    })).rejects.toBeInstanceOf(SyncScopeDeniedError);

    // Restore access to inspect: the server has no record and no change from the refused batch.
    const regrant = await fixture.signIn();
    expect(await fixture.server.snapshot({ grant: regrant })).toMatchObject({ records: [] });
    expect((await fixture.server.pull({ grant: regrant, cursor: null })).changes).toEqual([]);
  });

  it('keeps actor and target partitions separate', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    await fixture.client.write({ id: 'note-1', value: note({ title: 'shared-id' }) });

    // Another actor in the same app/environment/target sees nothing.
    const otherActor = fixture.scope.actorId === 'other-actor'
      ? { ...fixture.scope, targetId: 'other-target' }
      : { ...fixture.scope, actorId: 'other-actor' };
    expect(await fixture.local.readRecord({ scope: otherActor, id: 'note-1' })).toBeNull();
    expect(await fixture.local.listRecords({ scope: otherActor })).toEqual([]);
  });

  it('refuses a local commit whose mutation is in another scope, writing nothing to either', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();
    const otherScope = { ...fixture.scope, targetId: 'other-target' };

    await expect(fixture.local.commitWrite({
      grant,
      record: { id: 'note-b', value: note({ title: 'b' }), revision: 1, deleted: false },
      mutation: queuedMutation({
        mutationId: 'm-b',
        scope: otherScope,
        grantEpoch: grant.epoch,
        id: 'note-b',
        value: note({ title: 'b' }),
        baseRevision: 0,
      }),
    })).rejects.toBeInstanceOf(SyncScopeDeniedError);

    for (const scope of [fixture.scope, otherScope]) {
      expect(await fixture.local.listRecords({ scope })).toEqual([]);
      expect(await fixture.local.listQueue({ scope })).toEqual([]);
      expect(await fixture.local.readCursor({ scope })).toEqual({ cursor: null, epoch: null });
    }
  });

  it('refuses a local commit whose record id differs from the mutation id, writing nothing', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();

    await expect(fixture.local.commitWrite({
      grant,
      record: { id: 'note-1', value: note({ title: 'x' }), revision: 1, deleted: false },
      mutation: queuedMutation({
        mutationId: 'm-1',
        scope: fixture.scope,
        grantEpoch: grant.epoch,
        id: 'note-2',
        value: note({ title: 'x' }),
        baseRevision: 0,
      }),
    })).rejects.toBeInstanceOf(SyncScopeDeniedError);

    expect(await fixture.local.listRecords({ scope: fixture.scope })).toEqual([]);
    expect(await fixture.local.listQueue({ scope: fixture.scope })).toEqual([]);
    expect(await fixture.local.readCursor({ scope: fixture.scope })).toEqual({ cursor: null, epoch: null });
  });
});
