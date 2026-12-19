import { createToolSearchIndex } from '@jini-ai/core/tool-search-ranker';
import { describe, expect, it } from 'vitest';

import { createFuseToolSearchEngine } from '../fuse.js';
import { byId, ENGINE_DOCUMENTS, ENGINE_FIELDS, ENGINE_ROWS } from './engine-fixture.js';

describe('createFuseToolSearchEngine', () => {
  it('indexes analyzed terms and reports the query terms that hit each document alone', () => {
    const index = createFuseToolSearchEngine().build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS });
    expect(index.size).toBe(4);
    const hits = byId(index.search({ terms: ['campaign', 'paus', 'paus'] }));
    expect(hits.find(hit => hit.id === 1)?.matchedTerms).toEqual(['campaign', 'paus']);
    expect(hits.find(hit => hit.id === 0)?.matchedTerms).toContain('campaign');
    expect(hits.every(hit => hit.score > 0 && hit.score <= 1)).toBe(true);
    expect(index.search({ terms: [] })).toEqual([]);
  });

  it('is fuzzy by design: a near-miss term still finds the closest document first', () => {
    const index = createFuseToolSearchEngine().build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS });
    expect(index.search({ terms: ['campain'] }).length).toBeGreaterThan(0);
    const ranked = createToolSearchIndex({ rows: ENGINE_ROWS }, { engine: createFuseToolSearchEngine() });
    expect(ranked.engine).toBe('fuse');
    expect(ranked.search({ query: 'pause campaigns' })[0]).toMatchObject({ index: 1, matchedTermCoverage: 1 });
  });
});
