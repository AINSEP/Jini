/**
 * `ToolSearchEngine` backed by SQLite FTS5 on a connection the host lends (for example a
 * better-sqlite3 `Database`, or the catalog's own). It ranks with FTS5's `bm25()` and the field
 * weights as column weights, and indexes the ranker's analyzed terms pre-joined with spaces under
 * `porter unicode61`. `tokenchars` keeps the characters of the ranker's exact-id token (`=`, `.`,
 * `_`, `/`, `:`, `-`, `@`), so `=meta_ads.campaigns.create` stays one token. Porter runs again on
 * terms that are already stemmed, identically for documents and queries.
 *
 * One temporary FTS5 table per connection serves the active index. Searching an older
 * snapshot restores its rows to that table. The adapter borrows the connection.
 *
 * @example createSqliteCatalogStoreFactory({ db }, { engine: createSqliteFts5ToolSearchEngine({ db }) })
 */
import type { ToolSearchEngine, ToolSearchEngineDocument, ToolSearchEngineHit, ToolSearchEngineIndex } from '@jini-ai/core/tool-search-ranker';

import { distinctTerms, joinAnalyzedTerms } from './shared.js';

/** Borrowed, positional SQL only, the same subset the SQLite tool catalog uses. */
export interface ToolSearchFts5Db {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...bindings: unknown[]): readonly unknown[];
    run(...bindings: unknown[]): unknown;
  };
}

const TOKENIZE = `porter unicode61 tokenchars '=._/:-@'`;
const TABLE_NAME = 'jini_tool_search_fts5_active';
const TABLE = `temp.${TABLE_NAME}`;
let nextSnapshot = 0;

/** A term as an FTS5 string literal, so query syntax inside a term is never parsed. */
function quoteTerm(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

function activate(db: ToolSearchFts5Db, columns: readonly string[], rows: readonly (readonly (string | number)[])[]): void {
  // The first column identifies the snapshot in SQLite itself, so transaction rollback restores
  // the identity together with the rows.
  const current = db.prepare(`PRAGMA temp.table_info(${TABLE_NAME})`).all()[0] as { name: string } | undefined;
  if (current && current.name === columns[0]) return;
  db.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  db.exec(`CREATE VIRTUAL TABLE ${TABLE} USING fts5(${columns.join(', ')}, tokenize = "${TOKENIZE}")`);
  try {
    const insert = db.prepare(`INSERT INTO ${TABLE} (rowid, ${columns.join(', ')}) VALUES (?, ${columns.map(() => '?').join(', ')})`);
    for (const row of rows) insert.run(...row);
  } catch (error) {
    db.exec(`DROP TABLE ${TABLE}`);
    throw error;
  }
}

/** Query terms per document id, each probed alone. Every document of an OR query matches one.
 * Probe each term once so rarity and coverage use the same tokenizer as BM25. */
function probeQuery(db: ToolSearchFts5Db, table: string, size: number, terms: readonly string[]) {
  const probe = db.prepare(`SELECT rowid AS id FROM ${table} WHERE ${table.slice('temp.'.length)} MATCH ?`);
  const matched = new Map<number, string[]>();
  const common = new Set<string>();
  for (const term of terms) {
    const rows = probe.all(quoteTerm(term)) as readonly { id: number }[];
    if (rows.length > size / 2) common.add(term);
    for (const { id } of rows) {
      const previous = matched.get(id);
      if (previous === undefined) matched.set(id, [term]);
      else previous.push(term);
    }
  }
  return { matched, common };
}

function keepRelevantHits(hits: ToolSearchEngineHit[], common: ReadonlySet<string>): ToolSearchEngineHit[] {
  const hasSpecificMatch = hits.some(({ matchedTerms }) => matchedTerms.some(term => !common.has(term)));
  // Keep common-only searches usable, and keep corroborating matches on more than one term.
  return hasSpecificMatch ? hits.filter(({ matchedTerms }) => matchedTerms.length > 1 || !common.has(matchedTerms[0]!)) : hits;
}

export function createSqliteFts5ToolSearchEngine({ db }: { db: ToolSearchFts5Db }, _optional: Record<string, never> = {}): ToolSearchEngine {
  return {
    name: 'sqlite-fts5',
    build: ({ fields, documents }): ToolSearchEngineIndex => {
      const snapshot = ++nextSnapshot;
      const columns = fields.map((_, index) => `s${snapshot}_c${index}`);
      const rows = documents.map(document => [document.id, ...document.fields.map(joinAnalyzedTerms)]);
      const weights = fields.map(field => field.weight).join(', ');
      activate(db, columns, rows);
      return {
        size: rows.length,
        search: ({ terms }) => {
          const queryTerms = distinctTerms(terms);
          if (queryTerms.length === 0) return [];
          activate(db, columns, rows);
          const ranked = db.prepare(`SELECT rowid AS id, -bm25(${TABLE_NAME}, ${weights}) AS score FROM ${TABLE} WHERE ${TABLE_NAME} MATCH ?`);
          const { matched, common } = probeQuery(db, TABLE, rows.length, queryTerms);
          const hits = (ranked.all(queryTerms.map(quoteTerm).join(' OR ')) as readonly { id: number; score: number }[])
            .map(({ id, score }) => ({ id, score, matchedTerms: matched.get(id)! }));
          return keepRelevantHits(hits, common);
        },
      };
    },
  };
}
