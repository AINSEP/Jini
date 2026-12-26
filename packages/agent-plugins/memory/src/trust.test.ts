import { expect, it } from 'vitest';
import { createSqliteMemoryStore } from './sqlite.js';
import { openTestSqlite } from './test-sqlite.js';

it('records explicit use, provenance, confirmation, pinning and replacements separately', () => {
  const db = openTestSqlite(':memory:');
  try {
    const store = createSqliteMemoryStore({ db });
    const owner = { createdBy: 'owner', userId: 'owner' };
    const old = store.save({ type: 'note', title: 'Garden guidance', source: 'inferred' }, owner);
    const next = store.save({ type: 'note', title: 'Garden correction', source: 'user', confirmed: true, pinned: true }, owner);
    expect(next).toMatchObject({ source: 'user', lastConfirmedAt: expect.any(Number), pinned: true });
    store.search({ query: 'garden', ...owner });
    expect(store.read(old, owner)).toMatchObject({ source: 'inferred', timesUsed: 0, lastUsedAt: null });
    expect(store.markUsed(old, owner)).toMatchObject({ timesUsed: 1, lastUsedAt: expect.any(Number) });
    expect(store.save({ type: 'note', id: old.id, replacedBy: { type: next.type, id: next.id } }, owner))
      .toMatchObject({ replacedBy: { type: next.type, id: next.id }, timesUsed: 1 });
    expect(store.search({ query: 'garden', ...owner }).map(hit => hit.id)).toEqual([next.id]);
    expect(() => store.save({ type: 'note', id: next.id, replacedBy: { type: old.type, id: old.id } }, owner))
      .toThrow('The replacement must be an active, visible record.');
  } finally {
    db.close();
  }
});
