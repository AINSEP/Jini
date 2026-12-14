import { describe, expect, it } from 'vitest';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { SyncMutationConflictError } from '../core/errors.js';
import { note, queuedMutation } from './support.js';

function currentGrant(fixture: ReturnType<typeof createSyntheticSyncFixture>) {
  const epoch = fixture.grantAuthority.currentEpoch({ scope: fixture.scope });
  if (epoch === null) throw new Error('fixture is signed out');
  return { scope: fixture.scope, epoch };
}

describe('mutation id deduplication', () => {
  it('answers an exact replay with duplicate and keeps one change', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const grant = currentGrant(fixture);
    const mutation = queuedMutation({
      mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-1', value: note({ title: 'first' }), baseRevision: 0,
    });

    const first = await fixture.server.push({ grant, mutations: [mutation] });
    const replay = await fixture.server.push({ grant, mutations: [mutation] });

    expect(first.results[0]).toMatchObject({ status: 'applied', change: { sequence: 1 } });
    expect(replay.results[0]).toMatchObject({ status: 'duplicate', change: { sequence: 1 } });
    // The replay produced no second change.
    const page = await fixture.server.pull({ grant, cursor: null });
    expect(page.changes.map(change => change.sequence)).toEqual([1]);
  });

  it('refuses the same mutation id carrying a different payload', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const grant = currentGrant(fixture);
    const original = queuedMutation({
      mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-1', value: note({ title: 'first' }), baseRevision: 0,
    });
    const reuse = queuedMutation({
      mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-1', value: note({ title: 'different' }), baseRevision: 0,
    });

    await fixture.server.push({ grant, mutations: [original] });
    await expect(fixture.server.push({ grant, mutations: [reuse] })).rejects.toBeInstanceOf(SyncMutationConflictError);

    // The conflicting reuse wrote nothing: the record is still the original.
    const snapshot = await fixture.server.snapshot({ grant });
    expect(snapshot.records).toHaveLength(1);
    expect(snapshot.records[0]).toMatchObject({ revision: 1, value: { title: 'first' } });
  });

  it('replays the original sequence and revision after a later update', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const grant = currentGrant(fixture);
    const first = queuedMutation({
      mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-1', value: note({ title: 'first' }), baseRevision: 0,
    });
    const second = queuedMutation({
      mutationId: 'm-2', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-1', value: note({ title: 'second' }), baseRevision: 1,
    });

    const applied = await fixture.server.push({ grant, mutations: [first] });
    const updated = await fixture.server.push({ grant, mutations: [second] });
    const replay = await fixture.server.push({ grant, mutations: [first] });

    expect(applied.results[0]).toMatchObject({ status: 'applied', change: { sequence: 1, revision: 1 } });
    expect(updated.results[0]).toMatchObject({ status: 'applied', change: { sequence: 2, revision: 2 } });
    // The replay reports the originally accepted change, not the later head.
    expect(replay.results[0]).toMatchObject({
      status: 'duplicate', change: { sequence: 1, revision: 1, value: { title: 'first' } }, record: { revision: 1 },
    });
  });

  it('refuses the same mutation id and value when the record or base revision differs', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const grant = currentGrant(fixture);
    const value = note({ title: 'stable' });
    const original = queuedMutation({
      mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-1', value, baseRevision: 0,
    });
    const changedRecord = queuedMutation({
      mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-2', value, baseRevision: 0,
    });
    const changedBase = queuedMutation({
      mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-1', value, baseRevision: 5,
    });

    await fixture.server.push({ grant, mutations: [original] });
    await expect(fixture.server.push({ grant, mutations: [changedRecord] })).rejects.toBeInstanceOf(SyncMutationConflictError);
    await expect(fixture.server.push({ grant, mutations: [changedBase] })).rejects.toBeInstanceOf(SyncMutationConflictError);

    const snapshot = await fixture.server.snapshot({ grant });
    expect(snapshot.records).toHaveLength(1);
    expect(snapshot.records[0]).toMatchObject({ id: 'note-1', revision: 1, value: { title: 'stable' } });
  });

  it('refuses a reused id whose value changed under the first fingerprint, keeping the original receipt', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    const grant = currentGrant(fixture);
    const original = queuedMutation({
      mutationId: 'm-1', scope: fixture.scope, grantEpoch: grant.epoch,
      id: 'note-1', value: note({ title: 'first' }), baseRevision: 0,
    });
    // Same id, record and base, and the caller's stale fingerprint field, but a different value.
    const forged = Object.freeze({ ...original, value: note({ title: 'different' }) });

    const applied = await fixture.server.push({ grant, mutations: [original] });
    await expect(fixture.server.push({ grant, mutations: [forged] })).rejects.toBeInstanceOf(SyncMutationConflictError);
    const replay = await fixture.server.push({ grant, mutations: [original] });

    expect(replay.results[0]).toMatchObject({
      status: 'duplicate', change: { sequence: 1, revision: 1, value: { title: 'first' } }, record: { revision: 1 },
    });
    expect(replay.results[0]?.change).toEqual(applied.results[0]?.change);
    const page = await fixture.server.pull({ grant, cursor: null });
    expect(page.changes.map(change => change.sequence)).toEqual([1]);
    const snapshot = await fixture.server.snapshot({ grant });
    expect(snapshot.records).toEqual([expect.objectContaining({ id: 'note-1', revision: 1, value: { title: 'first', body: '' } })]);
  });
});
