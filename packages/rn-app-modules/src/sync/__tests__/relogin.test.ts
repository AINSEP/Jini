import { describe, expect, it } from 'vitest';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { note } from './support.js';

describe('re-login isolation', () => {
  it('does not report the previous grant checkpoint on an empty or successful push', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    await fixture.client.write({ id: 'first', value: note({ title: 'first' }) });
    expect((await fixture.client.syncNow()).pull.cursor).not.toBeNull();
    await fixture.signIn();
    expect((await fixture.client.push()).cursor).toBeNull();
    await fixture.client.write({ id: 'second', value: note({ title: 'second' }) });
    expect((await fixture.client.push()).cursor).toBeNull();
  });

  it('issues a fresh non-reusable epoch for a same-account re-login', async () => {
    const fixture = createSyntheticSyncFixture();
    const first = await fixture.signIn();
    await fixture.signOut();
    const second = await fixture.signIn();
    expect(second.epoch).toBeGreaterThan(first.epoch);
  });

  it('discards a delayed pull captured before sign-out so no data or cursor survives', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();
    await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });
    await fixture.client.push();

    // Hold the next applyChanges at a real await, launch it under the old grant, then let it
    // suspend before signing out and re-logging in. Without the barrier the in-memory commit is
    // synchronous and would already be resolved, proving nothing.
    fixture.barrier.arm('local.applyChanges');
    const delayed = fixture.local.applyChanges({
      grant, cursor: 'old-cursor',
      changes: [{ sequence: 1, id: 'note-1', revision: 1, value: note({ title: 'first' }), deleted: false }],
    });
    await fixture.barrier.whenSuspended();
    await fixture.signOut();
    await fixture.signIn();
    fixture.barrier.release();

    // The host refuses the commit: nothing is applied and the old cursor is not saved.
    expect(await delayed).toBe(false);
    expect(await fixture.client.get({ id: 'note-1' })).toBeNull();
    expect(await fixture.local.readCursor({ scope: fixture.scope })).toEqual({ cursor: null, epoch: null });
  });

  it('refuses to read cached records after the authority is revoked, before clearScope runs', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });

    // Revoke only; the local cache is still physically present.
    fixture.authorization.revoke({ scope: fixture.scope });
    await expect(fixture.client.get({ id: 'note-1' })).rejects.toMatchObject({ code: 'SYNC_SCOPE_DENIED' });
    expect(await fixture.local.readRecord({ scope: fixture.scope, id: 'note-1' })).not.toBeNull();
  });

  it('refuses a commit captured before sign-out even when the authority was not revoked first', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();
    // Sign out through the client only: the authority still reports the old epoch.
    await fixture.client.signOut();
    expect(fixture.authorization.currentEpoch({ scope: fixture.scope })).toBe(grant.epoch);
    expect(await fixture.local.applyChanges({
      grant, cursor: 'c', changes: [{ sequence: 1, id: 'note-1', revision: 1, value: note({ title: 'x' }), deleted: false }],
    })).toBe(false);
    expect(await fixture.local.listRecords({ scope: fixture.scope })).toEqual([]);
  });
});
