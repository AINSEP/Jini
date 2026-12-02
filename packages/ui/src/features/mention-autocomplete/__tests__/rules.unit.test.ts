import { describe, expect, it } from 'vitest';
import { ALL_CATEGORY_FILTER, DEFAULT_MAX_RESULTS_PER_CATEGORY, DEFAULT_TRIGGER_CHAR } from '../constants.js';
import {
  buildMentionToken, filterMentionItems, groupItemsByCategory, hasAnyResults,
  insertMentionToken, isCategoryVisible, mentionSelectionKey, readMentionTrigger,
} from '../rules.js';
import type { MentionCategory, MentionItem } from '../types.js';

describe('mention autocomplete defaults', () => {
  it('uses all categories, the at-sign trigger, and ten results per category', () => {
    expect({ filter: ALL_CATEGORY_FILTER, trigger: DEFAULT_TRIGGER_CHAR, cap: DEFAULT_MAX_RESULTS_PER_CATEGORY })
      .toEqual({ filter: 'all', trigger: '@', cap: 10 });
  });
});

describe('mention trigger detection', () => {
  it.each([
    { name: 'empty input', value: '', cursor: 0, expected: null },
    { name: 'empty token', value: '@', cursor: 1, expected: { start: 0, end: 1, query: '' } },
    { name: 'start of text', value: '@Ab-12', cursor: 6, expected: { start: 0, end: 6, query: 'Ab-12' } },
    { name: 'space boundary', value: 'hi @abc', cursor: 7, expected: { start: 3, end: 7, query: 'abc' } },
    { name: 'newline boundary', value: 'hi\n@x', cursor: 5, expected: { start: 3, end: 5, query: 'x' } },
    { name: 'tab boundary', value: '\t@x', cursor: 3, expected: { start: 1, end: 3, query: 'x' } },
    { name: 'text after cursor', value: 'hi @abc rest', cursor: 5, expected: { start: 3, end: 5, query: 'a' } },
    { name: 'email address', value: 'a@b', cursor: 3, expected: null },
    { name: 'punctuation boundary', value: '(@b', cursor: 3, expected: null },
    { name: 'space within token', value: '@a b', cursor: 4, expected: null },
    { name: 'trailing newline', value: '@a\n', cursor: 3, expected: null },
    { name: 'nested trigger', value: '@a@b', cursor: 4, expected: null },
    { name: 'latest trigger', value: '@old @new', cursor: 9, expected: { start: 5, end: 9, query: 'new' } },
  ])('detects only a live trigger: $name', ({ value, cursor, expected }) => {
    expect(readMentionTrigger({ value, cursor })).toEqual(expected);
  });

  it('escapes a custom regex metacharacter and excludes it from the token', () => {
    expect(readMentionTrigger({ value: 'use +a', cursor: 6 }, { triggerChar: '+' }))
      .toEqual({ start: 4, end: 6, query: 'a' });
    expect(readMentionTrigger({ value: 'use +a+b', cursor: 8 }, { triggerChar: '+' })).toBeNull();
    expect(readMentionTrigger({ value: '@a', cursor: 2 }, { triggerChar: '+' })).toBeNull();
  });

  it('prefixes labels exactly once with the selected trigger', () => {
    expect(buildMentionToken({ label: 'Alpha' })).toBe('@Alpha');
    expect(buildMentionToken({ label: '@Alpha' })).toBe('@Alpha');
    expect(buildMentionToken({ label: '' })).toBe('@');
    expect(buildMentionToken({ label: 'Alpha' }, { triggerChar: '/' })).toBe('/Alpha');
    expect(buildMentionToken({ label: '/Alpha' }, { triggerChar: '/' })).toBe('/Alpha');
  });
});

describe('mention insertion', () => {
  it.each([
    { name: 'empty text', value: '', expected: { nextValue: '@Beta ', cursor: 6 } },
    { name: 'existing text', value: 'Hello', expected: { nextValue: 'Hello\n@Beta ', cursor: 12 } },
    { name: 'whitespace-only text', value: ' \t', expected: { nextValue: ' \t@Beta ', cursor: 8 } },
  ])('appends without an active trigger: $name', ({ value, expected }) => {
    expect(insertMentionToken({ value, match: null, token: '@Beta' })).toEqual(expected);
  });

  it('replaces only the active token and collapses following whitespace', () => {
    expect(insertMentionToken({ value: 'Hi @ab \n\t tail  ', match: { start: 3, end: 6, query: 'ab' }, token: '@Beta' }))
      .toEqual({ nextValue: 'Hi @Beta tail  ', cursor: 9 });
  });

  it('preserves an adjacent suffix and places the cursor before it', () => {
    expect(insertMentionToken({ value: '@ab!', match: { start: 0, end: 3, query: 'ab' }, token: '@Beta' }))
      .toEqual({ nextValue: '@Beta !', cursor: 6 });
  });
});

describe('mention search and category selection', () => {
  const items: MentionItem[] = [
    { id: 'z', label: 'Beta', category: 'skills', meta: 'ALPHA metadata' },
    { id: 'a', label: 'Alpha tool', category: 'plugins' },
    { id: 'm', label: 'alphabet', category: 'skills' },
    { id: 'b', label: 'No match', category: 'plugins' },
  ];
  const categories: MentionCategory[] = [
    { id: 'plugins', label: 'Plugins' },
    { id: 'empty', label: 'Empty' },
    { id: 'skills', label: 'Skills' },
  ];

  it('normalizes the query and labels, filters before limiting, and preserves source order', () => {
    expect(filterMentionItems({ items, query: '  ALP  ' }, { maxResults: 1 }))
      .toEqual([{ id: 'a', label: 'Alpha tool', category: 'plugins' }]);
    expect(filterMentionItems({ items, query: '  ALP  ' })).toEqual([
      { id: 'a', label: 'Alpha tool', category: 'plugins' },
      { id: 'm', label: 'alphabet', category: 'skills' },
    ]);
    expect(filterMentionItems({ items, query: 'missing' })).toEqual([]);
  });

  it('uses the injected search text instead of always searching the label', () => {
    expect(filterMentionItems({ items, query: 'alpha' }, { getSearchText: (item) => item.meta ?? '' }))
      .toEqual([{ id: 'z', label: 'Beta', category: 'skills', meta: 'ALPHA metadata' }]);
  });

  it('returns a capped copy for a blank query and honors a zero cap', () => {
    const result = filterMentionItems({ items, query: ' \t' }, { maxResults: 2 });
    expect(result).toEqual([
      { id: 'z', label: 'Beta', category: 'skills', meta: 'ALPHA metadata' },
      { id: 'a', label: 'Alpha tool', category: 'plugins' },
    ]);
    expect(result).not.toBe(items);
    expect(filterMentionItems({ items, query: '' }, { maxResults: 0 })).toEqual([]);
    expect(items.map((item) => item.id)).toEqual(['z', 'a', 'm', 'b']);
  });

  it.each([
    { count: 9, expected: ['0', '1', '2', '3', '4', '5', '6', '7', '8'] },
    { count: 10, expected: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] },
    { count: 11, expected: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] },
  ])('caps default search and each category independently for $count items', ({ count, expected }) => {
    const entries = Array.from({ length: count }, (_, i) => ({ id: String(i), label: `Tool ${i}`, category: 'skills' }));
    const all = [...entries, ...entries.map((item) => ({ ...item, category: 'plugins' }))];
    expect(filterMentionItems({ items: entries, query: 'Tool' }).map((item) => item.id)).toEqual(expected);
    expect(groupItemsByCategory({ items: all, categories }).map((group) => ({
      category: group.category.id, ids: group.items.map((item) => item.id),
    }))).toEqual([{ category: 'plugins', ids: expected }, { category: 'skills', ids: expected }]);
  });

  it('groups in category order, preserves item order, and omits empty and unknown categories', () => {
    expect(groupItemsByCategory({ items: [...items, { id: 'unknown', label: 'Unknown', category: 'other' }], categories }, { maxItemsPerCategory: 1 }))
      .toEqual([
        { category: { id: 'plugins', label: 'Plugins' }, items: [{ id: 'a', label: 'Alpha tool', category: 'plugins' }] },
        { category: { id: 'skills', label: 'Skills' }, items: [{ id: 'z', label: 'Beta', category: 'skills', meta: 'ALPHA metadata' }] },
      ]);
  });

  it('shows only the active category and omits categories capped to zero', () => {
    expect(groupItemsByCategory({ items, categories }, { activeFilter: 'skills', maxItemsPerCategory: 1 }))
      .toEqual([{ category: { id: 'skills', label: 'Skills' }, items: [{ id: 'z', label: 'Beta', category: 'skills', meta: 'ALPHA metadata' }] }]);
    expect(groupItemsByCategory({ items, categories }, { activeFilter: 'unknown' })).toEqual([]);
    expect(groupItemsByCategory({ items, categories }, { maxItemsPerCategory: 0 })).toEqual([]);
    expect(groupItemsByCategory({ items: [], categories })).toEqual([]);
  });

  it('allows all or exactly the selected category', () => {
    expect(isCategoryVisible({ activeFilter: 'all', categoryId: 'skills' })).toBe(true);
    expect(isCategoryVisible({ activeFilter: 'skills', categoryId: 'skills' })).toBe(true);
    expect(isCategoryVisible({ activeFilter: 'plugins', categoryId: 'skills' })).toBe(false);
  });

  it('distinguishes equal item IDs in different categories in selection keys', () => {
    expect(mentionSelectionKey({ categoryId: 'skills', itemId: 'general' })).toBe('skills:general');
    expect(mentionSelectionKey({ categoryId: 'plugins', itemId: 'general' })).toBe('plugins:general');
    expect(mentionSelectionKey({ categoryId: 'skills', itemId: 'special' })).toBe('skills:special');
  });

  it('reports results only when grouping yields a visible category', () => {
    expect(hasAnyResults({ groups: groupItemsByCategory({ items, categories }) })).toBe(true);
    expect(hasAnyResults({ groups: groupItemsByCategory({ items, categories }, { activeFilter: 'empty' }) })).toBe(false);
  });
});
