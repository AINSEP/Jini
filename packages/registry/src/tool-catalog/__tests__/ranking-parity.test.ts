import Database from 'better-sqlite3';
import { createMemoryCatalog } from '@jini-ai/core/tool-catalog-memory';
import type { ToolSearchEngine } from '@jini-ai/core/tool-search-ranker';
import { openSqliteConnection } from '@jini-ai/db/sqlite';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { ensureToolCatalogTables, reseedToolCatalog, searchToolCatalog } from '../sqlite.js';
import { CAMPAIGN_CATALOG, FIRST_PARTY_CAMPAIGN_ID } from './fixtures/tool-search-catalog.js';
import { EVAL_CATALOG, EVAL_QUERIES } from './fixtures/tool-search-eval.js';

const drivers = [
  { name: 'node:sqlite', open: () => openSqliteConnection({ filePath: ':memory:' }) },
  { name: 'better-sqlite3', open: () => new Database(':memory:') },
];

const ALL = { limit: 1000 };
const entriesOf = (rows: readonly { id: string; description: string; keywords?: string; usageNotes?: string }[]) =>
  rows.map(row => ({ ...row, source: 'first-party' }));
const pairs = (hits: readonly { id: string; score: number }[]) => hits.map(({ id, score }) => [id, score]);

/** One point per matched term: a stand-in for a library engine, to prove both stores use the injected one. */
const countingEngine: ToolSearchEngine = {
  name: 'counting',
  build({ documents }) {
    const seen = documents.map(document => new Set(document.fields.flat()));
    return {
      size: documents.length,
      search: ({ terms }) => documents.flatMap(({ id }) => {
        const matchedTerms = terms.filter(term => seen[id]!.has(term));
        return matchedTerms.length ? [{ id, score: matchedTerms.length, matchedTerms }] : [];
      }),
    };
  },
};

describe.each(drivers)('memory and SQLite catalogs rank identically with $name', ({ open }) => {
  let db: ReturnType<typeof open>;

  beforeEach(() => {
    const current = open();
    db = current;
    onTestFinished(() => { current.close(); });
    ensureToolCatalogTables({ db });
    reseedToolCatalog({ db, entries: entriesOf(EVAL_CATALOG) });
  });

  it('returns the same ordered ids and scores for every evaluation query', () => {
    const memory = createMemoryCatalog(entriesOf(EVAL_CATALOG));
    for (const [query] of EVAL_QUERIES) {
      const sqlite = searchToolCatalog({ db, query }, ALL);
      expect(sqlite.length, query).toBeGreaterThan(0);
      expect(pairs(sqlite), query).toEqual(pairs(memory.search({ query }, ALL)));
    }
  });

  it('ranks through the same injected engine in both stores', () => {
    const memory = createMemoryCatalog(entriesOf(EVAL_CATALOG), { engine: countingEngine });
    for (const [query] of EVAL_QUERIES) {
      const sqlite = searchToolCatalog({ db, query }, { ...ALL, engine: countingEngine });
      expect(pairs(sqlite), query).toEqual(pairs(memory.search({ query }, ALL)));
    }
    // One-word queries get no phrase or NEAR bonus, so the score is the engine's own: a whole count
    // for the counting engine, a BM25F fraction for the default. Switching engines on one connection
    // rebuilds its cached index rather than reusing the old one.
    expect(searchToolCatalog({ db, query: 'png' }, { engine: countingEngine })[0]!.score).toBe(1);
    expect(searchToolCatalog({ db, query: 'png' })[0]!.score).not.toBe(1);
    expect(searchToolCatalog({ db, query: 'png' }, { engine: countingEngine })[0]!.score).toBe(1);
  });

  it('ranks the first-party campaign tool first among vendor ad tools for "create a campaign paused"', () => {
    reseedToolCatalog({ db, entries: entriesOf(CAMPAIGN_CATALOG) });
    const sqlite = searchToolCatalog({ db, query: 'create a campaign paused' });
    expect(sqlite[0]!.id).toBe(FIRST_PARTY_CAMPAIGN_ID);
    expect(pairs(sqlite)).toEqual(pairs(createMemoryCatalog(entriesOf(CAMPAIGN_CATALOG)).search({ query: 'create a campaign paused' })));
  });

  it('returns every hit for a negative limit and sees a reseed on the next search', () => {
    const everything = searchToolCatalog({ db, query: 'ad' }, { limit: -1 });
    expect(everything.length).toBeGreaterThan(10);
    expect(everything).toEqual(searchToolCatalog({ db, query: 'ad' }, ALL));
    reseedToolCatalog({ db, entries: entriesOf([{ id: 'only.tool', description: 'One ad tool' }]) });
    expect(searchToolCatalog({ db, query: 'ad' }, { limit: -1 }).map(hit => hit.id)).toEqual(['only.tool']);
  });
});
