import { createToolSearchIndex } from '@jini-ai/core/tool-search-ranker';
import { describe, expect, it, vi } from 'vitest';

import { createOramaToolSearchEngine } from '../orama.js';
import { byId, ENGINE_DOCUMENTS, ENGINE_FIELDS, ENGINE_ROWS } from './engine-fixture.js';

describe('createOramaToolSearchEngine', () => {
  it('indexes analyzed terms verbatim, adds per-term scores and reports the terms each hit contains', () => {
    const index = createOramaToolSearchEngine().build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS });
    expect(index.size).toBe(4);
    const hits = byId(index.search({ terms: ['campaign', 'paus', 'campaign'] }));
    expect(hits.map(({ id, matchedTerms }) => [id, matchedTerms])).toEqual([[0, ['campaign']], [1, ['campaign', 'paus']]]);
    const pauseOnly = index.search({ terms: ['paus'] })[0]!.score;
    const campaignOnly = index.search({ terms: ['campaign'] }).find(hit => hit.id === 1)!.score;
    expect(hits[1]!.score).toBeCloseTo(pauseOnly + campaignOnly, 9);
    // Orama alone would prefix-match "theme" to "themes"; the adapter keeps whole-term matches only.
    expect(index.search({ terms: ['theme'] }).map(hit => hit.id)).toEqual([2]);
    expect(index.search({ terms: ['=theme.set'] }).map(hit => hit.id)).toEqual([2]);
    expect(index.search({ terms: ['missing'] })).toEqual([]);
  });

  it('ranks through the shared ranker with full coverage for a document holding every term', () => {
    const index = createToolSearchIndex({ rows: ENGINE_ROWS }, { engine: createOramaToolSearchEngine() });
    expect(index.engine).toBe('orama');
    expect(index.search({ query: 'pause campaigns' })[0]).toMatchObject({ index: 1, matchedTermCoverage: 1 });
    expect(createToolSearchIndex({ rows: [] }, { engine: createOramaToolSearchEngine() }).search({ query: 'anything' })).toEqual([]);
  });
});

describe('createOramaToolSearchEngine with an asynchronous Orama', () => {
  async function engineWith(overrides: Record<string, unknown>) {
    vi.resetModules();
    vi.doMock('@orama/orama', async importOriginal => ({ ...await importOriginal<typeof import('@orama/orama')>(), ...overrides }));
    try {
      return (await import('../orama.js')).createOramaToolSearchEngine();
    } finally {
      vi.doUnmock('@orama/orama');
    }
  }

  it('names the asynchronous build rather than indexing nothing', async () => {
    const engine = await engineWith({ insertMultiple: () => Promise.resolve([]) });
    expect(() => engine.build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS }))
      .toThrow('Orama tool search engine: insertMultiple returned a Promise');
  });

  it('names the asynchronous search rather than returning no hits', async () => {
    const engine = await engineWith({ search: () => Promise.resolve({ hits: [] }) });
    const index = engine.build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS });
    expect(() => index.search({ terms: ['theme'] })).toThrow('Orama tool search engine: search returned a Promise');
  });
});
