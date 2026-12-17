import { expect, it } from 'vitest';
import { createMemoryCatalog } from '../tool-catalog-memory.js';

it('adds substring evidence separately at the ID, keyword, description and notes weights', () => {
  const catalog = createMemoryCatalog([
    { id: 'notes', description: 'Open a document', usageNotes: 'ALPHABET' },
    { id: 'description', description: 'ALPHABET', keywords: '' },
    { id: 'keywords', description: 'Open a document', keywords: 'ALPHABET' },
    { id: 'alphabet', description: 'Open a document', keywords: '' },
    { id: 'combined', description: 'ALPHABET', keywords: 'ALPHABET', usageNotes: 'BONUS alphabet', inputSchema: {} },
  ]);
  expect(catalog.search({ query: 'alpha bonus' })).toEqual([
    { id: 'alphabet', description: 'Open a document', score: 6 },
    { id: 'combined', description: 'ALPHABET', score: 6 },
    { id: 'keywords', description: 'Open a document', score: 4 },
    { id: 'description', description: 'ALPHABET', score: 1 },
    { id: 'notes', description: 'Open a document', score: 0.5 },
  ]);
});

it('preserves legacy one-point-per-term scoring, registration order and blank queries', () => {
  const entries = [{ id: 'alpha.first', description: 'Alpha' }, { id: 'alpha.second', description: 'Second' }];
  const catalog = createMemoryCatalog(entries);
  const expected = entries.map(entry => ({ ...entry, score: 1 }));
  expect(catalog.search({ query: 'ALPHA' })).toEqual(expected);
  expect(catalog.search({ query: ' \t' })).toEqual(expected);
});

it('scores a filler term only at word starts on enriched rows but still inside words on legacy rows', () => {
  const withinWords = [
    { id: 'needs.publishedArticleId', description: 'Published reference' },
    { id: 'stories.open', description: 'Bibliography' },
    { id: 'letters', description: 'éalpha' },
    { id: 'numbers', description: '2alpha' },
  ];
  const wordStart = { id: 'letters.alpha', description: 'First letter' };
  const enriched = createMemoryCatalog([
    ...withinWords.map(entry => ({ ...entry, keywords: 'Bibliography' })),
    { ...wordStart, keywords: '' },
  ]);
  expect(enriched.search({ query: 'a' })).toEqual([{ ...wordStart, score: 6 }]);
  expect(createMemoryCatalog(withinWords).search({ query: 'a' })).toEqual(
    withinWords.map(entry => ({ ...entry, score: 1 })),
  );
});

it('treats regex metacharacters as literal text in enriched queries', () => {
  const catalog = createMemoryCatalog([
    { id: 'arithmetic', description: 'Use C++', keywords: '' },
    { id: 'notation', description: 'Use C', keywords: '' },
  ]);
  expect(catalog.search({ query: 'c++' })).toEqual([{ id: 'arithmetic', description: 'Use C++', score: 1 }]);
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
