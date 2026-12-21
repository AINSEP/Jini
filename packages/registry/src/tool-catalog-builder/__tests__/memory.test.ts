import { expect, test } from 'vitest';
import { buildToolCatalogQuery, createMemoryCatalogStoreFactory, type ToolDescriptor } from '../index.js';

function catalog({ entries, source = 'desktop' }: { entries: readonly ToolDescriptor[]; source?: string }, _optional = {}) {
  return buildToolCatalogQuery({
    source: { list: () => entries },
    classifier: { classify: () => source },
    enricher: {
      authoredDescription: ({ description }) => description,
      indexedDescription: ({ description }) => `${description} enriched-token`,
    },
    storeFactory: createMemoryCatalogStoreFactory({}),
    clock: { nowMs: () => 0 },
  }, { includeSearchKeywords: false, includeDoc2query: false });
}

test('ranks case-insensitive whole-word matches by field weight, keeping registration order for ties', () => {
  const query = catalog({ entries: [
    { id: 'desktop.list_sites', description: 'List the websites' },
    { id: 'site.call_tool', description: 'Run a website tool' },
    { id: 'tool_gaps_list' },
  ] });
  const ranked = query.search({ query: '  WEBSITE\ttool ' });
  // Each term matches two of the three rows.
  // Both words beat one; an id word (weight 6) beats a description word (weight 1).
  expect(ranked.map(({ id }) => id)).toEqual(['site.call_tool', 'tool_gaps_list', 'desktop.list_sites']);
  expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
  expect(ranked[1]!.score).toBeGreaterThan(ranked[2]!.score);
  expect(query.search({ query: 'website' }, { limit: 1 }).map(({ id }) => id)).toEqual(['desktop.list_sites']);
  expect(query.search({ query: '  ' }).map(({ id, score }) => [id, score])).toEqual([
    ['desktop.list_sites', 1], ['site.call_tool', 1], ['tool_gaps_list', 1],
  ]);
  expect(query.search({ query: '' }, { limit: 0 })).toEqual([]);
  expect(query.search({ query: 'nothing-matches' })).toEqual([]);
  expect(query.search({ query: 'enriched-token' })).toEqual([]);
  expect(query.search({ query: 'gaps' })).toEqual([
    // BM25F: idf ln(1 + 2.5/1.5) over 3 rows, one id word at weight 6 in an average-length id, k1 1.2.
    { id: 'tool_gaps_list', description: '', source: 'desktop', provenance: 'first-party', score: expect.closeTo(Math.log(8 / 3) * 6 * 2.2 / 7.2, 12),
      readOnly: false, sideEffects: 'unknown',
      inputSignature: 'call describe_tool for the arguments' },
  ]);
});

test('uses the injected source and authored text, with the full schema on describe only', () => {
  const inputSchema = { type: 'object', required: ['name'], properties: { name: { type: 'string' } } };
  const query = catalog({ source: 'profile', entries: [{ id: 'with', description: 'Has schema', inputSchema }, { id: 'without' }] });
  const described = { id: 'with', description: 'Has schema', source: 'profile', provenance: 'first-party', readOnly: false, sideEffects: 'unknown' };
  expect(query.describe({ id: 'with' })).toEqual({ ...described, inputSchema });
  expect(query.describe({ id: 'without' })).toEqual({
    id: 'without', description: '', source: 'profile', provenance: 'first-party', readOnly: false, sideEffects: 'unknown',
  });
  expect(query.describe({ id: 'missing' })).toBeNull();
  // BM25F: idf ln 2 over 2 rows; "Has schema" is twice the average description length, so tf = 1/1.75.
  const tf = 1 / 1.75;
  expect(query.search({ query: 'schema' })).toEqual([{
    ...described, score: expect.closeTo(Math.log(2) * tf * 2.2 / (1.2 + tf), 12), inputSignature: 'name: string', signature: 'name: string',
  }]);
});

test('finds a declared skill by name with keyword enrichment disabled, without ranking on name fragments', () => {
  const description = 'Load workspace guidance.';
  const query = catalog({ entries: [
    { id: 'workspace.guide', description, metadata: { search: {
      keywords: 'sample applications', names: ['archive-watermark', 'apps-list', 'checklist'],
    } } },
    { id: 'apps.list', description: 'List apps in the workspace.' },
  ] });
  for (const phrase of [' Archive-Watermark ', 'Load the "archive-watermark" skill', 'checklist']) {
    expect(query.search({ query: phrase }, { limit: 1 })).toMatchObject([{ id: 'workspace.guide', description, score: 1 }]);
  }
  expect(query.search({ query: 'archive-watermark' }, { limit: 0 })).toEqual([]);
  expect(query.search({ query: 'list apps' }).map(hit => hit.id)).toEqual(['apps.list']);
  expect(query.search({ query: 'sample applications' })).toEqual([]);
  expect(query.describe({ id: 'workspace.guide' })?.description).toBe(description);
});

test('the backing store keeps builds independent and does not return schemas on its own search surface', () => {
  const factory = createMemoryCatalogStoreFactory({});
  const entry = { id: 'first', source: 'one', description: 'First snapshot' };
  const inputSchema = { type: 'object' };
  const entries = [{ ...entry, inputSchema }];
  const first = factory.create({ entries, builtAtIso: '2026-11-28T00:00:00Z' });
  entries.push({ id: 'second', source: 'two', description: 'Second snapshot', inputSchema });
  const second = factory.create({ entries, builtAtIso: '2026-11-28T00:00:01Z' });

  expect(first.describe({ id: 'second' })).toBeNull();
  expect(second.describe({ id: 'second' })?.source).toBe('two');
  expect(first.describe({ id: 'first' })).toEqual({ ...entry, inputSchema });
  // A repeated query word counts once: BM25F idf ln(4/3) for one row; saturation cancels at tf 1.
  expect(first.search({ query: 'snapshot snapshot' })).toEqual([{ ...entry, score: expect.closeTo(Math.log(4 / 3), 12) }]);
});
