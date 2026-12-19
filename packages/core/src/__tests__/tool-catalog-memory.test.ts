import { expect, it } from 'vitest';
import { createMemoryCatalog } from '../tool-catalog-memory.js';

/** BM25 idf over `rows` catalog rows of which `df` match the term. */
const idf = (rows: number, df: number) => Math.log(1 + (rows - df + 0.5) / (df + 0.5));

/** Same rows and order as `expected`, each score equal to its expected value to float precision. */
// `expected` rows are the whole hit (id, description, ...), so the type admits more than `score`.
type ScoredRow = Readonly<Record<string, unknown>> & { readonly score: number };
function expectScored(actual: readonly ScoredRow[], expected: readonly ScoredRow[]) {
  expect(actual.map(({ score: _score, ...rest }) => rest)).toEqual(expected.map(({ score: _score, ...rest }) => rest));
  actual.forEach((hit, index) => expect(hit.score).toBeCloseTo(expected[index]?.score ?? Number.NaN, 12));
}

it('adds substring evidence separately at the ID, keyword, description and notes weights', () => {
  const catalog = createMemoryCatalog([
    { id: 'notes', description: 'Open a document', usageNotes: 'ALPHABET' },
    { id: 'description', description: 'ALPHABET', keywords: '' },
    { id: 'keywords', description: 'Open a document', keywords: 'ALPHABET' },
    { id: 'alphabet', description: 'Open a document', keywords: '' },
    { id: 'combined', description: 'ALPHABET', keywords: 'ALPHABET', usageNotes: 'BONUS alphabet', inputSchema: {} },
  ]);
  // 5 rows; 'alpha' matches all five (df 5), 'bonus' only `combined`'s notes (df 1).
  const alpha = idf(5, 5);
  const bonus = idf(5, 1);
  expectScored(catalog.search({ query: 'alpha bonus' }), [
    { id: 'combined', description: 'ALPHABET', score: (1 + 4 + 0.5) * alpha + 0.5 * bonus },
    { id: 'alphabet', description: 'Open a document', score: 6 * alpha },
    { id: 'keywords', description: 'Open a document', score: 4 * alpha },
    { id: 'description', description: 'ALPHABET', score: 1 * alpha },
    { id: 'notes', description: 'Open a document', score: 0.5 * alpha },
  ]);
});

it('preserves legacy one-weight-per-term scoring, registration order and blank queries', () => {
  const entries = [{ id: 'alpha.first', description: 'Alpha' }, { id: 'alpha.second', description: 'Second' }];
  const catalog = createMemoryCatalog(entries);
  // 2 rows, both match 'alpha' (df 2); a blank query keeps the flat score of 1.
  expectScored(catalog.search({ query: 'ALPHA' }), entries.map(entry => ({ ...entry, score: 1 * idf(2, 2) })));
  expect(catalog.search({ query: ' \t' })).toEqual(entries.map(entry => ({ ...entry, score: 1 })));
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
  // Enriched: 5 rows, only `letters.alpha` matches at a word start (df 1).
  expectScored(enriched.search({ query: 'a' }), [{ ...wordStart, score: 6 * idf(5, 1) }]);
  // Legacy: 4 rows, every one contains 'a' somewhere inside (df 4).
  expectScored(createMemoryCatalog(withinWords).search({ query: 'a' }),
    withinWords.map(entry => ({ ...entry, score: 1 * idf(4, 4) })));
});

it('treats regex metacharacters as literal text in enriched queries', () => {
  const catalog = createMemoryCatalog([
    { id: 'arithmetic', description: 'Use C++', keywords: '' },
    { id: 'notation', description: 'Use C', keywords: '' },
  ]);
  // 2 rows, only `arithmetic` matches (df 1).
  expectScored(catalog.search({ query: 'c++' }), [{ id: 'arithmetic', description: 'Use C++', score: 1 * idf(2, 1) }]);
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
