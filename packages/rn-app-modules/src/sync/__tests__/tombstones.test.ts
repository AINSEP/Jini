import { describe, expect, it } from 'vitest';
import { createSyntheticSyncFixture } from '../testing/index.js';
import { note } from './support.js';

describe('tombstones', () => {
  it('applies a tombstone and never resurrects it with an older change', async () => {
    const fixture = createSyntheticSyncFixture();
    const grant = await fixture.signIn();

    // A record at revision 2, its tombstone at revision 3, then a delayed revision-2 change.
    await fixture.local.applyChanges({
      grant, cursor: 'c1',
      changes: [{ sequence: 1, id: 'note-1', revision: 2, value: note({ title: 'live' }), deleted: false }],
    });
    await fixture.local.applyChanges({
      grant, cursor: 'c2',
      changes: [{ sequence: 2, id: 'note-1', revision: 3, value: note({ title: 'live' }), deleted: true }],
    });
    await fixture.local.applyChanges({
      grant, cursor: 'c3',
      changes: [{ sequence: 3, id: 'note-1', revision: 2, value: note({ title: 'stale' }), deleted: false }],
    });

    const head = await fixture.client.get({ id: 'note-1' });
    expect(head).toMatchObject({ id: 'note-1', revision: 3, deleted: true });
  });

  it('keeps a live record visible after a normal push and pull', async () => {
    const fixture = createSyntheticSyncFixture();
    await fixture.signIn();
    await fixture.client.write({ id: 'note-1', value: note({ title: 'first' }) });
    await fixture.client.push();
    await fixture.client.pull();
    expect(await fixture.client.get({ id: 'note-1' })).toMatchObject({ deleted: false, revision: 1 });
  });
});
