import { expect, it } from 'vitest';
import { keepNewerEdit, rebaseDraft } from '../rebase-draft.js';

it('takes the stored value unless the field was edited since the save began', () => {
  const sent = { title: 'a', slug: 'a', tags: ['x'] };
  expect(rebaseDraft({ current: { title: 'a typed', slug: 'a', tags: ['x'] }, sent, saved: { title: 'A', slug: 'a-2', tags: ['x', 'y'] } }))
    .toEqual({ title: 'a typed', slug: 'a-2', tags: ['x', 'y'] });
});

it('compares by content, so an edit typed and undone is not an edit', () => {
  expect(keepNewerEdit({ current: [{ id: 1 }], sent: [{ id: 1 }], saved: [{ id: 1, url: '/x' }] })).toEqual([{ id: 1, url: '/x' }]);
  expect(keepNewerEdit({ current: undefined, sent: null, saved: 'stored' })).toBeUndefined();
});

it('keeps fields added or removed during the save, and follows the stored key order', () => {
  const rebased = rebaseDraft<Record<string, unknown>>({ current: { b: 1, added: true }, sent: { b: 1, removed: 1, dropped: 1 }, saved: { removed: 1, a: 0, b: 1 } });
  expect(rebased).toEqual({ a: 0, b: 1, added: true });
  const unchanged = rebaseDraft<Record<string, unknown>>({ current: { b: 1, a: 0 }, sent: { b: 1, a: 0 }, saved: { a: 0, b: 1 } });
  expect(JSON.stringify(unchanged)).toBe('{"a":0,"b":1}');
});
