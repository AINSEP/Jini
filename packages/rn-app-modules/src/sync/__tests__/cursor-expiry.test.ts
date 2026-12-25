import { describe, expect, it } from 'vitest';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { SyncCursorError } from '../core/errors.js';
import { note, queuedMutation } from './support.js';

function currentGrant(fixture: ReturnType<typeof createSyntheticSyncFixture>) {
  const epoch = fixture.grantAuthority.currentEpoch({ scope: fixture.scope });
  if (epoch === null) throw new Error('fixture is signed out');
  return { scope: fixture.scope, epoch };
}

describe('cursor expiry and resnapshot', () => {
  it('keeps a newer snapshot revision when retrying a lost acknowledgement', async () => {
    const fixture = createSyntheticSyncFixture({ retention: 1 });
    const grant = await fixture.signIn();
    await fixture.client.write({ id: 'note', value: note({ title: 'first' }) });
    fixture.faults.failOnce('local.applyPush.beforeCursor');
    await expect(fixture.client.push()).rejects.toThrow();
    const remote = queuedMutation({
      mutationId: 'remote', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note', value: note({ title: 'second' }), baseRevision: 1,
    });
    await fixture.server.push({ grant, mutations: [remote] });
    expect((await fixture.client.pull()).resnapshot).toBe(true);
    expect((await fixture.client.push()).results[0]?.status).toBe('duplicate');
    expect(await fixture.client.get({ id: 'note' })).toMatchObject({ revision: 2, value: { title: 'second' } });
  });

  it('still pulls a remote edit after pushing a local edit', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();
    const initial = await fixture.client.pull();
    const remote = queuedMutation({
      mutationId: 'remote-edit', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'remote-note', value: note({ title: 'remote' }), baseRevision: 0,
    });
    await fixture.server.push({ grant, mutations: [remote] });
    await fixture.client.write({ id: 'local-note', value: note({ title: 'local' }) });

    const { push, pull } = await fixture.client.syncNow();

    expect(push.cursor).toBe(initial.cursor);
    expect(pull.changes.map(change => change.id)).toEqual(['remote-note', 'local-note']);
    expect(await fixture.client.get({ id: 'remote-note' })).toMatchObject({ value: { title: 'remote' } });
  });

  it('resnapshots a first pull when earlier history has been pruned', async () => {
    const fixture = createSyntheticSyncFixture({ retention: 1 });
    const grant = await fixture.signIn();
    const mutations = ['first', 'second'].map(id => queuedMutation({
      mutationId: id, id, scope: fixture.scope, grantEpoch: grant.epoch,
      value: note({ title: id }), baseRevision: 0,
    }));
    await fixture.server.push({ grant, mutations });
    const edit = await fixture.client.write({ id: 'draft', value: note({ title: 'unsent' }) });

    expect(await fixture.client.pull()).toMatchObject({ resnapshot: true, discarded: false });
    expect(await fixture.client.get({ id: 'draft' })).toEqual(edit.record);
    expect(await fixture.client.get({ id: 'first' })).toMatchObject({ value: { title: 'first' } });
  });

  it('resnapshots the client when its saved cursor fell below the retained window', async () => {
    // Retention 1: each pushed change retires the previous one, so the window advances by one
    // per push. A cursor at `nextRetained - 1` is still resumable, so the saved cursor must fall
    // strictly below the window before it expires.
    const fixture = createSyntheticSyncFixture({ retention: 1 });
    await fixture.signIn();
    await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });
    await fixture.client.push();
    const staleCursor = (await fixture.client.pull()).cursor;
    expect(staleCursor).not.toBeNull();

    // Two more pushes: after the first, nextRetained is 2 and the cursor (1) is still resumable;
    // after the second, nextRetained is 3 and the cursor (1) is strictly below it.
    await fixture.client.write({ id: 'note-2', value: note({ title: 'second' }) });
    await fixture.client.push();
    await fixture.client.write({ id: 'note-3', value: note({ title: 'third' }) });
    await fixture.client.push();

    // Pulling the now-expired cursor resnapshots instead of returning a wrong page.
    const pulled = await fixture.client.pull({ cursor: staleCursor });
    expect(pulled).toMatchObject({ resnapshot: true, discarded: false, changes: [] });
    // The snapshot cursor is the server high-water, so the next pull resumes cleanly.
    const next = await fixture.client.pull();
    expect(next).toMatchObject({ resnapshot: false, discarded: false });
    // Every record survives the resnapshot because a snapshot carries the full replica.
    const ids = (await fixture.local.listRecords({ scope: fixture.scope })).map(record => record.id).sort();
    expect(ids).toEqual(['note-1', 'note-2', 'note-3']);
  });

  it('keeps the prior records and cursor when a resnapshot faults before commit', async () => {
    const fixture = createSyntheticSyncFixture({ retention: 1 });
    await fixture.signIn();
    await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });
    await fixture.client.push();
    const staleCursor = (await fixture.client.pull()).cursor;
    expect(staleCursor).not.toBeNull();
    await fixture.client.write({ id: 'note-2', value: note({ title: 'second' }) });
    await fixture.client.push();
    await fixture.client.write({ id: 'note-3', value: note({ title: 'third' }) });
    await fixture.client.push();

    // An unpushed local write is an optimistic head the server snapshot does not carry, so a
    // resnapshot that wrote its draft before the checkpoint would visibly drop it.
    await fixture.client.write({ id: 'note-4', value: note({ title: 'local-only' }) });
    const before = await fixture.local.readCursor({ scope: fixture.scope });
    expect(before.cursor).not.toBeNull();

    fixture.faults.failOnce('local.saveSnapshot.beforeCursor');
    await expect(fixture.client.pull({ cursor: staleCursor }))
      .rejects.toThrow('injected fault at local.saveSnapshot.beforeCursor');

    const ids = (await fixture.local.listRecords({ scope: fixture.scope })).map(record => record.id).sort();
    expect(ids).toEqual(['note-1', 'note-2', 'note-3', 'note-4']);
    const after = await fixture.local.readCursor({ scope: fixture.scope });
    expect(after).toEqual(before);
  });

  it('refuses a cursor that belongs to another scope', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const grant = currentGrant(fixture);
    await expect(
      fixture.server.pull({ grant, cursor: JSON.stringify(['["other-app","preview","u","t"]', 1]) }),
    ).rejects.toBeInstanceOf(SyncCursorError);
  });
});
