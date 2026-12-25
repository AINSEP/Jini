import { createSearchEnricher } from '@jini-ai/core/tool-catalog-memory';
import { expect, test } from 'vitest';
import {
  assertToolCatalogFindability,
  buildToolCatalogQuery,
  checkToolCatalogFindability,
  createMemoryCatalogStoreFactory,
  type ToolDescriptor,
} from '../index.js';

function fixture(descriptors: readonly ToolDescriptor[]) {
  return {
    source: { list: () => descriptors },
    storeFactory: createMemoryCatalogStoreFactory({}),
    enricher: createSearchEnricher({ marker: ' — keywords: ', keywords: {}, questions: {} }),
    classifier: { classify: () => 'test' },
    clock: { nowMs: () => 0 },
  };
}

test('checks all authored example queries, including terms only in those queries', () => {
  const args = fixture([
    { id: 'lookup', description: 'Find an entry.\nUse when: You need a record.', metadata: {
      search: { keywords: 'directory', names: ['reference lookup'], queries: ['quokka', 'wombat'] },
    } },
    { id: 'archive', description: 'Retire an entry.', metadata: { search: { queries: ['wallaby'] } } },
    { id: 'create', description: 'Create an entry.' },
  ]);
  expect(assertToolCatalogFindability(args)).toEqual({ queriesChecked: 3, misses: [], confusablePairs: [] });
  const catalog = buildToolCatalogQuery(args, { includeDoc2query: false });
  expect(catalog.search({ query: 'quokka' })).toEqual([]);
  expect(catalog.search({ query: 'directory' }).map(hit => hit.id)).toEqual(['lookup']);
  expect(catalog.describe({ id: 'lookup' })).not.toHaveProperty('keywords');
  const [named] = catalog.search({ query: 'reference lookup' });
  expect(named?.id).toBe('lookup');
  expect(named).not.toHaveProperty('keywords');
});

test('reports reciprocal first-place hits even when both tools rank in the top three', () => {
  const args = fixture([
    { id: 'alpha', metadata: { search: { queries: ['beta'] } } },
    { id: 'beta', metadata: { search: { queries: ['alpha'] } } },
  ]);
  expect(assertToolCatalogFindability(args)).toEqual({
    queriesChecked: 2, misses: [], confusablePairs: [['alpha', 'beta']],
  });
});

test('fails for a tool outside the top three and shows the competing hits', () => {
  const args = fixture([
    { id: 'target', metadata: { search: { queries: ['quokka'] } } },
    { id: 'quokka_alpha' }, { id: 'quokka_beta' }, { id: 'quokka_gamma' },
  ]);
  expect(checkToolCatalogFindability(args)).toEqual({
    queriesChecked: 1,
    misses: [{ id: 'target', query: 'quokka', topHits: ['quokka_alpha', 'quokka_beta', 'quokka_gamma'] }],
    confusablePairs: [],
  });
  expect(() => assertToolCatalogFindability(args)).toThrow(
    'target for "quokka": quokka_alpha, quokka_beta, quokka_gamma',
  );
});

test('ranks each compatibility action under the combined tool and keeps exact descriptions callable', () => {
  const args = fixture([
    { id: 'review', description: 'Review a comment.', metadata: { search: { aliases: ['approve', 'restore'] } } },
    { id: 'approve', description: 'Accept a comment.', metadata: { search: { queries: ['approve a pending comment'] } } },
    { id: 'restore', description: 'Recover a comment.', metadata: { search: { queries: ['restore a hidden comment'] } } },
    { id: 'history', description: 'Show comment history.' },
  ]);
  const catalog = buildToolCatalogQuery(args);
  expect(assertToolCatalogFindability(args)).toEqual({ queriesChecked: 2, misses: [], confusablePairs: [] });
  expect(catalog.describe({ id: 'restore' })).toMatchObject({ id: 'restore', description: 'Recover a comment.' });
  const hits = catalog.search({ query: 'restore a hidden comment' }, { limit: 3 });
  // `history` shares one word of three with this query, a weak tail behind the complete `restore` match.
  expect(hits.map(hit => hit.id)).toEqual(['review']);
  expect(hits[0]?.description).toBe('Review a comment.');
  // Where the tail is strong enough to stay, the folded actions take one place beside the other tool.
  expect(catalog.search({ query: 'comment history' }, { limit: 3 }).map(hit => hit.id)).toEqual(['history', 'review']);
  const scoped = buildToolCatalogQuery({ ...args, source: { list: () => args.source.list().slice(1) } });
  expect(scoped.search({ query: 'restore a hidden comment' })[0]?.id).toBe('restore');
});

test('ranks each authored discovery field in catalog entries', () => {
  const catalog = buildToolCatalogQuery(fixture([{
    id: 'lookup', description: 'Find an entry.', purpose: 'Retain an anthology.',
    usageNotes: 'Use the stackroom.', keywords: 'bibliography',
    metadata: { search: { keywords: 'manuscript' } },
  }]));
  for (const query of ['anthology', 'stackroom', 'bibliography', 'manuscript']) {
    expect(catalog.search({ query }).map(hit => hit.id)).toEqual(['lookup']);
  }
  expect(catalog.describe({ id: 'lookup' })).toMatchObject({ purpose: 'Retain an anthology.', usageNotes: 'Use the stackroom.', keywords: 'bibliography' });
});
