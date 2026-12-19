/**
 * Accuracy of the shared ranker against SQLite FTS5 on one labeled query set, so the owner can choose
 * which path survives with numbers in hand. Neither path is deleted: the catalog keeps its FTS5 table.
 *
 * The FTS5 side replays the query main shipped before the shared ranker: alphanumeric terms OR'd
 * together, `bm25()` weighted id 6, description 1, keywords 4, usage notes 0.5, and a 1.5 phrase or
 * 1.35 NEAR/4 boost, ties broken by id. It runs once with FTS5's default `unicode61` tokenizer (what
 * main shipped) and once with `porter unicode61` (stemming), each in its own scratch table.
 */
import Database from 'better-sqlite3';
import { createMemoryCatalog } from '@jini-ai/core/tool-catalog-memory';
import { describe, expect, it, onTestFinished } from 'vitest';
import { EVAL_CATALOG, EVAL_QUERIES } from './fixtures/tool-search-eval.js';

type Ranker = (query: string) => readonly string[];

function fts5Ranker(tokenize: string): Ranker {
  const db = new Database(':memory:');
  onTestFinished(() => { db.close(); });
  db.exec(`CREATE VIRTUAL TABLE eval_fts USING fts5(id, description, keywords, usage_notes, tokenize = '${tokenize}')`);
  const insert = db.prepare('INSERT INTO eval_fts (id, description, keywords, usage_notes) VALUES (?, ?, ?, ?)');
  for (const tool of EVAL_CATALOG) insert.run(tool.id, tool.description, tool.keywords ?? '', tool.usageNotes ?? '');
  return (query) => {
    const terms = [...new Set(query.toLowerCase().match(/[a-z0-9]+/g) ?? [])].slice(0, 16);
    const quoted = terms.map(term => `"${term}"`);
    const boost = terms.length > 1
      ? `CASE WHEN rowid IN (SELECT rowid FROM eval_fts WHERE eval_fts MATCH ?) THEN 1.5
              WHEN rowid IN (SELECT rowid FROM eval_fts WHERE eval_fts MATCH ?) THEN 1.35 ELSE 1.0 END`
      : '1.0';
    const bindings = terms.length > 1 ? [`"${terms.join(' ')}"`, `NEAR(${quoted.join(' ')}, 4)`] : [];
    const rows = db.prepare(
      `SELECT id, -bm25(eval_fts, 6.0, 1.0, 4.0, 0.5) * (${boost}) AS score FROM eval_fts
       WHERE eval_fts MATCH ? ORDER BY score DESC, id`,
    ).all(...bindings, quoted.join(' OR ')) as { id: string }[];
    return rows.map(row => row.id);
  };
}

function sharedRanker(): Ranker {
  const catalog = createMemoryCatalog(EVAL_CATALOG.map(tool => ({ ...tool, source: 'first-party' })));
  return (query) => catalog.search({ query }, { limit: EVAL_CATALOG.length }).map(hit => hit.id);
}

/** Top-1 and top-3 hit counts and mean reciprocal rank over the labeled set, plus the queries missed at rank 1. */
function measure(rank: Ranker) {
  const ranks = EVAL_QUERIES.map(([query, expected]) => ({ query, rank: rank(query).indexOf(expected) + 1 }));
  const reciprocal = ranks.reduce((sum, { rank: r }) => sum + (r === 0 ? 0 : 1 / r), 0);
  return {
    top1: ranks.filter(({ rank: r }) => r === 1).length,
    top3: ranks.filter(({ rank: r }) => r >= 1 && r <= 3).length,
    mrr: Number((reciprocal / ranks.length).toFixed(3)),
    missedTop1: ranks.filter(({ rank: r }) => r !== 1).map(({ query, rank: r }) => `${query} → ${r || 'absent'}`),
  };
}

describe(`tool-search accuracy on ${EVAL_QUERIES.length} labeled queries`, () => {
  // Pinned so a change to either path shows up here as a reviewed number, not a silent drift.
  // FTS5 misses "resize copy artboard" because it does not split camelCase ids; the shared ranker
  // ranks page.navigate 4th for "go to another page" because all four page.* tools match only "page".
  const sharedMisses = ['go to another page → 4', 'open a shell → 2', 'show my inbox → 2'];
  const fts5Misses = ['resize copy artboard → 3', 'open a shell → 2', 'show my inbox → 2'];

  it.each([
    ['FTS5 unicode61 (what main shipped)', () => fts5Ranker('unicode61'), { top1: 41, top3: 44, mrr: 0.962, missedTop1: fts5Misses }],
    ['FTS5 porter unicode61', () => fts5Ranker('porter unicode61'), { top1: 41, top3: 44, mrr: 0.962, missedTop1: fts5Misses }],
    ['the shared BM25F ranker', sharedRanker, { top1: 41, top3: 43, mrr: 0.96, missedTop1: sharedMisses }],
  ] as const)('%s', (_name, ranker, expected) => {
    expect(measure(ranker())).toEqual(expected);
  });
});
