import Database from 'better-sqlite3';
import { createToolSearchIndex } from '@jini-ai/core/tool-search-ranker';
import { afterEach, describe, expect, it } from 'vitest';

import { createSqliteFts5ToolSearchEngine } from '../sqlite-fts5.js';
import { byId, ENGINE_DOCUMENTS, ENGINE_FIELDS, ENGINE_ROWS } from './engine-fixture.js';

const open: Database.Database[] = [];
function lentDb(): Database.Database {
  const db = new Database(':memory:');
  open.push(db);
  return db;
}
afterEach(() => { for (const db of open.splice(0)) db.close(); });

describe('createSqliteFts5ToolSearchEngine', () => {
  it('indexes analyzed terms on the lent connection and reports the query terms each hit contains', () => {
    const index = createSqliteFts5ToolSearchEngine({ db: lentDb() }).build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS });
    expect(index.size).toBe(4);
    const hits = byId(index.search({ terms: ['campaign', 'paus', 'paus'] }));
    expect(hits.map(({ id, matchedTerms }) => [id, matchedTerms])).toEqual([[0, ['campaign']], [1, ['campaign', 'paus']]]);
    expect(hits.every(hit => hit.score > 0)).toBe(true);
    // tokenchars keep the exact-id token whole; a quote inside a term is a literal, never FTS5 syntax.
    expect(index.search({ terms: ['=theme.set'] }).map(hit => hit.id)).toEqual([2]);
    expect(index.search({ terms: ['"theme" OR "campaign"'] })).toEqual([]);
    expect(index.search({ terms: [] })).toEqual([]);
  });

  it('keeps common-only matches for broad searches and drops them when a specific term matches', () => {
    const rows = [
      { id: 'invoice', description: 'Open invoice' },
      { id: 'folder', description: 'Open folder' },
      { id: 'report', description: 'Open report' },
    ];
    const index = createToolSearchIndex({ rows }, { engine: createSqliteFts5ToolSearchEngine({ db: lentDb() }) });
    expect(index.search({ query: 'open invoice' }).map(hit => hit.index)).toEqual([0]);
    expect(index.search({ query: 'open' })).toHaveLength(3);
  });

  it('drops single-word hits when a result matches both common query terms', () => {
    const rows = [
      { id: 'invoice', description: 'Open invoice' },
      { id: 'folder', description: 'Open folder' },
      { id: 'archive', description: 'Archive folder' },
    ];
    const index = createToolSearchIndex({ rows }, { engine: createSqliteFts5ToolSearchEngine({ db: lentDb() }) });
    expect(index.search({ query: 'open folder' }).map(hit => hit.index)).toEqual([1]);
  });

  it('builds a fresh table per build, so an earlier index keeps answering, and ranks through the shared ranker', () => {
    const db = lentDb();
    const engine = createSqliteFts5ToolSearchEngine({ db });
    const first = engine.build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS });
    const second = engine.build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS.slice(0, 1) });
    // FTS5's porter tokenizer stems again, so the already-analyzed "themes" also meets "theme".
    expect(byId(first.search({ terms: ['theme'] })).map(hit => hit.id)).toEqual([2, 3]);
    expect(second.search({ terms: ['theme'] })).toEqual([]);
    // A second engine on the same connection skips the table names the first one took.
    const other = createSqliteFts5ToolSearchEngine({ db }).build({ fields: ENGINE_FIELDS, documents: ENGINE_DOCUMENTS.slice(2) });
    expect(byId(other.search({ terms: ['theme', 'campaign'] })).map(hit => hit.id)).toEqual([2, 3]);
    expect(first.search({ terms: ['campaign'] })).toHaveLength(2);
    const ranked = createToolSearchIndex({ rows: ENGINE_ROWS }, { engine });
    expect(ranked.engine).toBe('sqlite-fts5');
    expect(ranked.search({ query: 'pause campaigns' })[0]).toMatchObject({ index: 1, matchedTermCoverage: 1 });
  });
});
