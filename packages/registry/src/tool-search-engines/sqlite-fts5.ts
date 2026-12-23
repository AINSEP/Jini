/**
 * `ToolSearchEngine` backed by SQLite FTS5 on a connection the host lends (for example a
 * better-sqlite3 `Database`, or the catalog's own). It ranks with FTS5's `bm25()` and the field
 * weights as column weights, and indexes the ranker's analyzed terms pre-joined with spaces under
 * `porter unicode61`. `tokenchars` keeps the characters of the ranker's exact-id token (`=`, `.`,
 * `_`, `/`, `:`, `-`, `@`), so `=meta_ads.campaigns.create` stays one token. Porter runs again on
 * terms that are already stemmed, identically for documents and queries.
 *
 * Each build creates a new `temp` FTS5 table on the lent connection and fills it; the table lives
 * until the connection closes, so a host that rebuilds often should close and reopen the
 * connection, or use another engine. The adapter never opens or closes the connection.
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
const TABLE_PREFIX = 'jini_tool_search_fts5_';

/** A term as an FTS5 string literal, so query syntax inside a term is never parsed. */
function quoteTerm(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

/** The next temp table name not yet on the connection; another engine may share it. */
function freeTableName(db: ToolSearchFts5Db, sequence: { next: number }): string {
  const taken = db.prepare(`SELECT 1 FROM temp.sqlite_master WHERE name = ?`);
  let name: string;
  do {
    sequence.next += 1;
    name = `${TABLE_PREFIX}${sequence.next}`;
  } while (taken.all(name).length > 0);
  return name;
}

function createTable(db: ToolSearchFts5Db, sequence: { next: number }, fieldCount: number, documents: readonly ToolSearchEngineDocument[]): string {
  const table = `temp.${freeTableName(db, sequence)}`;
  const columns = Array.from({ length: fieldCount }, (_, index) => `c${index}`);
  db.exec(`CREATE VIRTUAL TABLE ${table} USING fts5(${columns.join(', ')}, tokenize = "${TOKENIZE}")`);
  const insert = db.prepare(`INSERT INTO ${table} (rowid, ${columns.join(', ')}) VALUES (?, ${columns.map(() => '?').join(', ')})`);
  for (const document of documents) insert.run(document.id, ...document.fields.map(joinAnalyzedTerms));
  return table;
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
  const sequence = { next: 0 };
  return {
    name: 'sqlite-fts5',
    build: ({ fields, documents }): ToolSearchEngineIndex => {
      const table = createTable(db, sequence, fields.length, documents);
      const name = table.slice('temp.'.length);
      const ranked = db.prepare(`SELECT rowid AS id, -bm25(${name}, ${fields.map(field => field.weight).join(', ')}) AS score FROM ${table} WHERE ${name} MATCH ?`);
      return {
        size: documents.length,
        search: ({ terms }) => {
          const queryTerms = distinctTerms(terms);
          if (queryTerms.length === 0) return [];
          const { matched, common } = probeQuery(db, table, documents.length, queryTerms);
          const hits = (ranked.all(queryTerms.map(quoteTerm).join(' OR ')) as readonly { id: number; score: number }[])
            .map(({ id, score }) => ({ id, score, matchedTerms: matched.get(id)! }));
          return keepRelevantHits(hits, common);
        },
      };
    },
  };
}
