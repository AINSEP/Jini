import { expect, it } from 'vitest';
import { createMemoryProfiles } from './profile.js';
import { openTestSqlite } from './test-sqlite.js';

it('stores a short personal profile and preserves it after a refused edit', () => {
  const db = openTestSqlite(':memory:');
  try {
    const profile = createMemoryProfiles(db);
    expect(profile.save('owner', ['Prefer short summaries'])).toEqual(['Prefer short summaries']);
    expect(() => profile.save('owner', ['é'.repeat(800), 'é'.repeat(800)])).toThrow('2048 UTF-8 bytes');
    expect(createMemoryProfiles(db).read('owner')).toEqual(['Prefer short summaries']);
    expect(profile.read('visitor')).toEqual([]);
  } finally {
    db.close();
  }
});
