import { expect, it } from 'vitest';
import { createMemoryCatalog } from '../tool-catalog-memory.js';
import { createToolSearchIndex } from '../tool-search-ranker.js';

/** The memory catalog must report exactly the shared ranker's order and scores. */
function rankerHits(rows: readonly { id: string; description: string }[], query: string) {
  return createToolSearchIndex({ rows }).search({ query }).map(({ index, score }) => ({
    id: rows[index]!.id, description: rows[index]!.description, score,
  }));
}

it('ranks whole-word evidence by field weight and never returns schema, keywords or notes', () => {
  const entries = [
    { id: 'notes', description: 'Open a document', usageNotes: 'ALPHABET' },
    { id: 'description', description: 'ALPHABET', keywords: '' },
    { id: 'keywords', description: 'Open a document', keywords: 'ALPHABET' },
    { id: 'alphabet', description: 'Open a document', keywords: '' },
    { id: 'combined', description: 'ALPHABET', keywords: 'ALPHABET', usageNotes: 'BONUS alphabet', inputSchema: {} },
  ];
  const hits = createMemoryCatalog(entries).search({ query: 'alphabet bonus' });
  expect(hits.map(hit => hit.id)).toEqual(['combined', 'alphabet', 'keywords', 'description', 'notes']);
  expect(hits).toEqual(rankerHits(entries, 'alphabet bonus'));
  for (const hit of hits) expect(Object.keys(hit).sort()).toEqual(['description', 'id', 'score']);
  // Prefix matching is gone: "alpha" is not evidence for "alphabet".
  expect(createMemoryCatalog(entries).search({ query: 'alpha' })).toEqual([]);
});

it('ranks rows without keywords or notes like every other row, and lists blank queries in registration order', () => {
  const entries = [{ id: 'alpha.second', description: 'Second' }, { id: 'alpha.first', description: 'Alpha' }];
  const catalog = createMemoryCatalog(entries);
  expect(catalog.search({ query: 'ALPHA' }).map(hit => hit.id)).toEqual(['alpha.first', 'alpha.second']);
  expect(catalog.search({ query: 'ALPHA' })).toEqual(rankerHits(entries, 'ALPHA'));
  expect(catalog.search({ query: ' \t' })).toEqual(entries.map(entry => ({ ...entry, score: 1 })));
  expect(catalog.search({ query: ' \t' }, { limit: 1 })).toEqual([{ ...entries[0], score: 1 }]);
  expect(catalog.describe({ id: 'alpha.first' })).toEqual(entries[1]);
  expect(catalog.describe({ id: 'missing' })).toBeNull();
});

// Regression: word-start matching let the filler "a" score against "ads", "account" and "audience".
it('scores the filler "a" only as a whole word, never inside or at the start of another word', () => {
  const entries = [
    { id: 'needs.publishedArticleId', description: 'Published reference' },
    { id: 'meta_ads.accounts', description: 'Audience and account settings' },
    { id: 'letters.alpha', description: 'First letter' },
    { id: 'letters.pick', description: 'Pick a letter' },
  ];
  expect(createMemoryCatalog(entries).search({ query: 'a' }).map(hit => hit.id)).toEqual(['letters.pick']);
});

it('reads regex and operator characters in a query as plain words', () => {
  const entries = [
    { id: 'arithmetic', description: 'Use C++', keywords: '' },
    { id: 'notation', description: 'Use C', keywords: '' },
  ];
  // "+" is never indexed, so "c++" searches for "c": an equal tie that keeps registration order.
  const hits = createMemoryCatalog(entries).search({ query: 'c++ (' });
  expect(hits.map(hit => hit.id)).toEqual(['arithmetic', 'notation']);
  expect(hits[0]!.score).toBe(hits[1]!.score);
});

it('ranks through an injected engine instead of the built-in one', () => {
  const entries = [{ id: 'first', description: 'alpha' }, { id: 'second', description: 'alpha beta' }];
  const engine = {
    name: 'reverse',
    build: ({ documents }: { documents: readonly { id: number }[] }) => ({
      size: documents.length,
      search: () => documents.map(({ id }) => ({ id, score: id + 1, matchedTerms: ['alpha'] })),
    }),
  };
  expect(createMemoryCatalog(entries, { engine }).search({ query: 'alpha' })).toEqual([
    { id: 'second', description: 'alpha beta', score: 2 }, { id: 'first', description: 'alpha', score: 1 },
  ]);
});

it('ranks a rare-term description above ids that merely share a common term', () => {
  const noise = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'].map(name => ({
    id: `om_${name}_campaign`, description: `Manage the ${name} setting`, keywords: '',
  }));
  const catalog = createMemoryCatalog([
    ...noise,
    { id: 'om_measure_results', description: 'Report spend, clicks, impressions and performance', keywords: '' },
  ]);
  const hits = catalog.search({ query: 'campaign spend and performance insights metrics report by campaign' });
  expect(hits[0]?.id).toBe('om_measure_results');
});

it('scores a repeated query term the same as a single one', () => {
  const catalog = createMemoryCatalog([
    { id: 'alpha_tool', description: 'Alpha work', keywords: '' },
    { id: 'beta_tool', description: 'Beta work', keywords: '' },
  ]);
  expect(catalog.search({ query: 'alpha alpha ALPHA' })).toEqual(catalog.search({ query: 'alpha' }));
  expect(catalog.search({ query: 'alpha' })[0]?.score).toBeGreaterThan(0);
});
