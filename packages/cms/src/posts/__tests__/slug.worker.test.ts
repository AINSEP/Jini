import { expect, test, vi } from 'vitest';
import { derivePostSlugBase, MAX_SLUG_LENGTH, DERIVED_SLUG_SUFFIX_ROOM } from '../slug.js';

// Worker slugging must resolve only the trim leaf, rather than loading the primitives barrel.
vi.mock('@jini-ai/core/primitives', () => { throw new Error('worker loaded the primitives barrel'); });

test('worker slugging trims a dash introduced at the length boundary and retains the fallback', () => {
  const prefix = 'a'.repeat(MAX_SLUG_LENGTH - DERIVED_SLUG_SUFFIX_ROOM - 1);
  expect(derivePostSlugBase({ title: `${prefix} tail` })).toBe(prefix);
  expect(derivePostSlugBase({ title: '!!!' })).toBe('untitled');
});
