import { createToolSearchIndex } from '@jini-ai/core/tool-search-ranker';
import { describe, expect, it } from 'vitest';

import { createMiniSearchToolSearchEngine } from '../minisearch.js';
import { byId, ENGINE_DOCUMENTS, ENGINE_FIELDS, ENGINE_ROWS } from './engine-fixture.js';

describe('createMiniSearchToolSearchEngine', () => {
  it('indexes analyzed terms verbatim and reports the query terms each hit contains', () => {
    const index = createMiniSearchToolSearchEngine().build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS });
    expect(index.size).toBe(4);
    const hits = byId(index.search({ terms: ['campaign', 'paus'] }));
    expect(hits.map(({ id, matchedTerms }) => [id, [...matchedTerms].sort()])).toEqual([[0, ['campaign']], [1, ['campaign', 'paus']]]);
    expect(hits.every(hit => hit.score > 0)).toBe(true);
    // No prefix matching: "theme" never reaches the document that only holds "themes".
    expect(index.search({ terms: ['theme'] }).map(hit => hit.id)).toEqual([2]);
    expect(index.search({ terms: ['=theme.set'] }).map(hit => hit.id)).toEqual([2]);
    expect(index.search({ terms: ['missing'] })).toEqual([]);
  });

  it('ranks through the shared ranker with full coverage for a document holding every term', () => {
    const index = createToolSearchIndex({ rows: ENGINE_ROWS }, { engine: createMiniSearchToolSearchEngine() });
    expect(index.engine).toBe('minisearch');
    const [first] = index.search({ query: 'pause campaigns' });
    expect(first).toMatchObject({ index: 1, matchedTermCoverage: 1 });
  });
});
