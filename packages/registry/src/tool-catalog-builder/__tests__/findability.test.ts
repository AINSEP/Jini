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
