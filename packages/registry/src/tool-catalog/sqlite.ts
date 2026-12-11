/**
 * @module db/tool-catalog/tool-catalog
 *
 * A durable, searchable snapshot of a `ToolRegistry`'s public descriptors (id/description/
 * inputSchema — never the handler or policy) — v0 of `ai-control-plane.md` §29 /
 * `PROP-tool-catalog-discovery-2026-07-26.md`, scoped down for a first real end-to-end proof
 * rather than the full design: no versioning, no principal narrowing, no provider indirection.
 * Every row's id is still resolved against a live `ToolRegistry`/`ToolExecutor` at call time —
 * this table only makes that id *discoverable* before the caller already knows it.
 *
 * Deliberately NOT wired into `schema/migrate.ts` — `migrate.ts`'s own header explains why
 * (`capability_definitions`/`capability_executions` were added there 2026-07-24 and removed
 * 2026-07-25 for having zero consumers in every daemon's database). `ensureToolCatalogTables`
 * is called only by a host that actually seeds and queries this table, avoiding tables nothing reads.
 *
 * Ranking is **FTS5 + `bm25()`**, not `LIKE` — verified against this repo's own `better-sqlite3`
 * build (FTS5 is compiled in). `PROP` §5.3 sequences `LIKE` first and treats FTS5 as a later
 * swap once row counts justify it; at v0's actual row count (tens of tools) that swap costs
 * nothing extra to do now, so there is no hand-rolled scorer to throw away later. `tool_catalog`
 * is FTS5's external-content table (`content='tool_catalog', content_rowid='rowid'`) — the
 * canonical row lives once, in a plain table any other query/dump tool can read; the FTS index is
 * rebuilt wholesale on every reseed rather than kept in sync via triggers, since `reseedToolCatalog`
 * already replaces the entire table in one transaction. Column weights (id 6x description, matching
 * the asymmetry `examples/nlweb-demo`'s keyword-scoring spike measured) are passed to `bm25()` at
 * query time, not baked into the index. Keywords count more than prose, while usage notes count
 * less so boilerplate cannot outweigh authored vocabulary.
 */
import { discoveryInputSignature } from '@jini-ai/core/tool-call-text';

import type { ToolCatalogEntry, ToolCatalogSearchHit, ToolSearchEngine } from './index.js';
export type { ToolCatalogEntry, ToolCatalogSearchHit, ToolSearchEngine, ToolSearchHit } from './index.js';

/** Borrowed, positional SQL only. The catalog never opens or closes the driver's handle. */
export interface ToolCatalogSqliteDb {
  exec(sql: string): void;
  prepare(sql: string): {
    // Driver declarations differ on named bindings. The catalog only calls these positionally.
    all(...bindings: unknown[]): readonly unknown[];
    get(...bindings: unknown[]): unknown;
    run(...bindings: unknown[]): unknown;
  };
}

function withCatalogSavepoint(db: ToolCatalogSqliteDb, write: () => void): void {
  // A savepoint works both on a bare handle and inside a host-owned transaction.
  db.exec('SAVEPOINT jini_tool_catalog_write');
  try {
    write();
    db.exec('RELEASE SAVEPOINT jini_tool_catalog_write');
  } catch (error) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT jini_tool_catalog_write; RELEASE SAVEPOINT jini_tool_catalog_write');
    } catch {
      // Do not mask the write error or release a savepoint whose rollback failed.
    }
    throw error;
  }
}

function columnNames(db: ToolCatalogSqliteDb, pragma: string): ReadonlySet<string> {
  const rows = db.prepare(pragma).all() as readonly { name: string }[];
  return new Set(rows.map(({ name }) => name));
}

const REBUILD_FTS = "INSERT INTO tool_catalog_fts(tool_catalog_fts) VALUES('rebuild')";

/** Idempotent. Safe to call repeatedly (`IF NOT EXISTS`), matching `migrate()`'s own convention. */
export function ensureToolCatalogTables({ db }: { db: ToolCatalogSqliteDb }, _optional: Record<string, never> = {}): void {
  withCatalogSavepoint(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tool_catalog (
        id                TEXT NOT NULL PRIMARY KEY,
        description       TEXT NOT NULL,
        input_schema_json TEXT CHECK (input_schema_json IS NULL OR json_valid(input_schema_json)),
        source            TEXT NOT NULL DEFAULT 'first-party',
        updated_at        INTEGER NOT NULL,
        keywords          TEXT,
        usage_notes       TEXT
      );
    `);
    const columns = columnNames(db, 'PRAGMA table_info(tool_catalog)');
    if (!columns.has('keywords')) db.exec('ALTER TABLE tool_catalog ADD COLUMN keywords TEXT');
    if (!columns.has('usage_notes')) db.exec('ALTER TABLE tool_catalog ADD COLUMN usage_notes TEXT');

    const ftsColumns = columnNames(db, 'PRAGMA table_info(tool_catalog_fts)');
    if (ftsColumns.has('keywords') && ftsColumns.has('usage_notes')) return;
    // FTS5 cannot add columns in place. Swap only the derived index and rebuild from canonical rows.
    db.exec(`
      DROP TABLE IF EXISTS tool_catalog_fts;
      CREATE VIRTUAL TABLE tool_catalog_fts USING fts5(
        id, description, keywords, usage_notes,
        content='tool_catalog', content_rowid='rowid'
      );
    `);
    db.exec(REBUILD_FTS);
  });
}

/**
 * Replaces the entire catalog with `entries` in one transaction — this table is a *snapshot* of
 * whatever `ToolRegistry` a host assembled at boot, not an independently-edited store (§7.2's
 * "the agent may never write the catalog" holds trivially at v0: nothing here accepts writes
 * from a run at all). A tool no longer registered — the id simply is not in `entries` — is gone
 * from the snapshot on the next reseed, which is the correct behavior for an append-only
 * `ToolRegistry`: this table can only ever lag it, never diverge from it.
 *
 * Rebuilds the FTS5 index wholesale afterward (`INSERT INTO tool_catalog_fts(tool_catalog_fts)
 * VALUES('rebuild')`) rather than via triggers — correct and sufficient because every reseed
 * already replaces 100% of the rows in the same transaction.
 */
export function reseedToolCatalog(
  { db, entries }: { db: ToolCatalogSqliteDb; entries: readonly ToolCatalogEntry[] },
  { now = Date.now() }: { now?: number } = {},
): void {
  withCatalogSavepoint(db, () => {
    db.prepare('DELETE FROM tool_catalog').run();
    const insert = db.prepare(`
      INSERT INTO tool_catalog (id, description, input_schema_json, source, updated_at, keywords, usage_notes)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const entry of entries) {
      insert.run(
        entry.id,
        entry.description,
        entry.inputSchema === undefined ? null : JSON.stringify(entry.inputSchema),
        entry.source,
        now,
        entry.keywords ?? null,
        entry.usageNotes ?? null,
      );
    }
    db.exec(REBUILD_FTS);
  });
}

export function getToolCatalogEntry({ db, id }: { db: ToolCatalogSqliteDb; id: string }, _optional: Record<string, never> = {}): ToolCatalogEntry | null {
  const row = db.prepare('SELECT id, description, input_schema_json, source FROM tool_catalog WHERE id = ?').get(id) as
    | { id: string; description: string; input_schema_json: string | null; source: string }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    description: row.description,
    source: row.source,
    ...(row.input_schema_json === null ? {} : { inputSchema: JSON.parse(row.input_schema_json) as unknown }),
  };
}

const MAX_MATCH_TERMS = 16;

/** Alphanumeric tokens only — deliberate: an FTS5 MATCH string built from these can never contain FTS5 query-syntax operators (`"`, `*`, `NOT`, `NEAR`, column filters), so a query string is never treated as anything but plain terms. */
function tokenize(text: string): { proximityTerms: string[]; orTerms: Set<string> } {
  const proximityTerms: string[] = [];
  const orTerms = new Set<string>();
  for (const [term] of text.toLowerCase().matchAll(/[a-z0-9]+/g)) {
    // Keep repetitions for proximity, but do not let them displace distinct OR terms.
    if (proximityTerms.length < MAX_MATCH_TERMS) proximityTerms.push(term);
    orTerms.add(term);
    if (orTerms.size === MAX_MATCH_TERMS) break; // Bound the work SQLite does for OR, phrase and NEAR.
  }
  return { proximityTerms, orTerms };
}

// CASE makes phrase and NEAR mutually exclusive. Only the query shape is interpolated into SQL.
// A 1.5× phrase boost rewards word order without letting incidental prose outrank strong ID matches.
const PROXIMITY_BOOST = `CASE
  WHEN tc.rowid IN (SELECT rowid FROM tool_catalog_fts WHERE tool_catalog_fts MATCH ?) THEN 1.5
  WHEN tc.rowid IN (SELECT rowid FROM tool_catalog_fts WHERE tool_catalog_fts MATCH ?) THEN 1.35
  ELSE 1.0 END`;

const quoteTerm = (term: string) => `"${term}"`;

/**
 * `PROP` §6.1's `search_tools`: candidates only. Matched rows' schemas are read internally to
 * compute bounded signatures, never returned. Never returns an empty-query "everything" page.
 *
 * Terms are OR'd (`term1 OR term2 OR ...`), not FTS5's implicit AND, so a multi-word query still
 * surfaces a tool matching only one significant word — the same behavior a hand-rolled
 * any-term-scores scorer would give, but ranked by real BM25 instead of a hand-tuned weight sum.
 */
export function searchToolCatalog(
  { db, query }: { db: ToolCatalogSqliteDb; query: string },
  { limit = 10 }: { limit?: number | undefined } = {},
): readonly ToolCatalogSearchHit[] {
  return rankToolCatalog({ db, query, limit }).rows.map((row) => ({
    id: row.id, description: row.description, source: row.source, score: row.score,
    inputSignature: discoveryInputSignature({ inputSchema: row.input_schema_json === null ? undefined : JSON.parse(row.input_schema_json) as unknown }),
  }));
}

interface RankedCatalogRow {
  readonly rowid: number | bigint;
  readonly id: string;
  readonly description: string;
  readonly source: string;
  readonly score: number;
  readonly input_schema_json: string | null;
}

function rankToolCatalog({ db, query, limit }: { db: ToolCatalogSqliteDb; query: string; limit: number }) {
  const { proximityTerms: terms, orTerms } = tokenize(query);
  if (terms.length === 0) return { rows: [], orTerms };

  const quoted = terms.map(quoteTerm);
  const boost = terms.length > 1 ? PROXIMITY_BOOST : '1.0';
  const boostBindings = terms.length > 1 ? [`"${terms.join(' ')}"`, `NEAR(${quoted.join(' ')}, 4)`] : [];
  // bm25() returns a cost (smaller/more-negative = better match); invert to a positive score so
  // callers see "higher is better", matching every other ranked-result convention in this repo.
  const rows = db
    .prepare(
      `SELECT tc.rowid, tc.id, tc.description, tc.source, tc.input_schema_json,
              -bm25(tool_catalog_fts, 6.0, 1.0, 4.0, 0.5) * (${boost}) AS score
       FROM tool_catalog_fts
       JOIN tool_catalog tc ON tc.rowid = tool_catalog_fts.rowid
       WHERE tool_catalog_fts MATCH ?
       ORDER BY score DESC, tc.id
       LIMIT ?`,
    )
    .all(...boostBindings, Array.from(orTerms, quoteTerm).join(' OR '), limit) as readonly RankedCatalogRow[];

  return { rows, orTerms };
}

/** Wraps the existing FTS5 index on a borrowed connection. */
export function createSqliteToolSearchEngine({ db }: { db: ToolCatalogSqliteDb }, _optional: Record<string, never> = {}): ToolSearchEngine {
  return {
    index(entries) {
      ensureToolCatalogTables({ db });
      reseedToolCatalog({ db, entries });
    },
    search(query, { limit }) {
      const { rows, orTerms } = rankToolCatalog({ db, query, limit });
      if (rows.length === 0) return [];
      // Reuse FTS5's tokenizer for evidence, including its diacritic folding and hidden index columns.
      // One MATCH per term, then membership by rowid. A single `rowid = ? AND ... MATCH ?` probe
      // relies on FTS5 honoring both constraints at once; where its plan keys on the rowid alone
      // it credits a hit with terms only other rows matched.
      const matching = db.prepare('SELECT rowid FROM tool_catalog_fts WHERE tool_catalog_fts MATCH ?');
      const matchedRows = [...orTerms].map(term => ({
        term, rowids: new Set((matching.all(quoteTerm(term)) as readonly { rowid: number | bigint }[]).map(row => Number(row.rowid))),
      }));
      return rows.map(({ rowid, id, score }) => ({
        id, score, matchedTerms: matchedRows.filter(({ rowids }) => rowids.has(Number(rowid))).map(({ term }) => term),
      }));
    },
  };
}
