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
 * Ranking comes from `@jini-ai/core/tool-search-ranker`, the BM25F ranker the in-memory catalog
 * also uses, so the same rows and query give the same order in both stores. SQLite stays the
 * durable store; rows are loaded once and indexed in memory (catalogs are tens to a few thousand
 * tools), and the index is rebuilt after any reseed. FTS5 + `bm25()` ranked here until 2026-12-17;
 * it was dropped because it could not stem ("campaigns" missed "campaign"), split dotted or camelCase
 * ids poorly, and disagreed with the in-memory ranker on the same catalog. What still holds from
 * that design: a query is plain terms, never syntax, and only its first 16 distinct terms count.
 *
 * `tool_catalog_fts` (external-content FTS5 over id, description, keywords, usage_notes) is still
 * created and rebuilt on every reseed, but it no longer decides ranking. It is kept so a later
 * change can use it as a candidate pre-filter for very large catalogs; see `searchToolCatalog`.
 */
import { DEFAULT_TOOL_SEARCH_LIMIT, discoveryInputSignature, toolSearchHitText } from '@jini-ai/core/tool-call-text';
import { bm25fToolSearchEngine, createToolSearchIndex, type ToolSearchEngine, type ToolSearchIndex } from '@jini-ai/core/tool-search-ranker';

import type { ToolCatalogEntry, ToolCatalogSearchHit } from './index.js';
export type { ToolCatalogEntry, ToolCatalogSearchHit } from './index.js';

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

interface RankedRow {
  readonly rowid: number; readonly id: string; readonly description: string; readonly source: string;
  readonly purpose: string | null;
  readonly provenance: ToolCatalogEntry['provenance'] | null;
  readonly serverName: string | null;
}

/**
 * One ranker index per connection, built from its rows on first search and dropped by every reseed
 * or schema upgrade made through this module, or by a search with a different engine. Rows written
 * by raw SQL, by another connection, or rolled back by a host transaction after a search are not
 * seen until the next reseed.
 */
const searchIndexes = new WeakMap<ToolCatalogSqliteDb, {
  rows: readonly RankedRow[]; index: ToolSearchIndex; engine: ToolSearchEngine;
}>();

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
        usage_notes       TEXT,
        purpose           TEXT,
        provenance        TEXT,
        server_name       TEXT,
        search_phrases    TEXT CHECK (search_phrases IS NULL OR json_valid(search_phrases))
      );
    `);
    const columns = columnNames(db, 'PRAGMA table_info(tool_catalog)');
    if (!columns.has('keywords')) db.exec('ALTER TABLE tool_catalog ADD COLUMN keywords TEXT');
    if (!columns.has('usage_notes')) db.exec('ALTER TABLE tool_catalog ADD COLUMN usage_notes TEXT');
    if (!columns.has('purpose')) db.exec('ALTER TABLE tool_catalog ADD COLUMN purpose TEXT');

    // Existing catalogs can be read before they are reseeded with provenance.
    if (!columns.has('provenance')) db.exec('ALTER TABLE tool_catalog ADD COLUMN provenance TEXT');
    if (!columns.has('server_name')) db.exec('ALTER TABLE tool_catalog ADD COLUMN server_name TEXT');
    if (!columns.has('search_phrases')) db.exec('ALTER TABLE tool_catalog ADD COLUMN search_phrases TEXT');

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
  searchIndexes.delete(db);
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
  { now = Date.now(), snapshotToken }: { now?: number; snapshotToken?: string } = {},
): void {
  try {
    writeCatalogRows({ db, entries, now, snapshotToken });
  } finally {
    // Success or rollback, the next search re-reads committed rows and rebuilds the index.
    searchIndexes.delete(db);
  }
}

function writeCatalogRows({ db, entries, now, snapshotToken }: {
  db: ToolCatalogSqliteDb; entries: readonly ToolCatalogEntry[]; now: number; snapshotToken: string | undefined;
}): void {
  withCatalogSavepoint(db, () => {
    db.prepare('DELETE FROM tool_catalog').run();
    const insert = db.prepare(`
      INSERT INTO tool_catalog (id, description, input_schema_json, source, updated_at, keywords, usage_notes, purpose, provenance, server_name, search_phrases)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        entry.purpose ?? null,
        entry.provenance ?? null,
        entry.serverName ?? null,
        entry.searchPhrases === undefined ? null : JSON.stringify(entry.searchPhrases),
      );
    }
    db.exec(REBUILD_FTS);
    // A direct reseed invalidates every builder snapshot previously activated on these rows.
    // The marker rolls back with the rows when a borrowed connection is in a host transaction.
    db.exec(`CREATE TABLE IF NOT EXISTS tool_catalog_snapshot (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      token TEXT NOT NULL
    )`);
    db.prepare('DELETE FROM tool_catalog_snapshot').run();
    if (snapshotToken !== undefined) {
      db.prepare('INSERT INTO tool_catalog_snapshot (singleton, token) VALUES (1, ?)').run(snapshotToken);
    }
  });
}

export function getToolCatalogEntry({ db, id }: { db: ToolCatalogSqliteDb; id: string }, _optional: Record<string, never> = {}): ToolCatalogEntry | null {
  const row = db.prepare('SELECT id, description, purpose, input_schema_json, source, provenance, server_name AS serverName FROM tool_catalog WHERE id = ?').get(id) as
    | (RankedRow & { input_schema_json: string | null })
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    description: row.description,
    ...(row.purpose === null ? {} : { purpose: row.purpose }),
    source: row.source,
    ...storedProvenance(row),
    ...(row.input_schema_json === null ? {} : { inputSchema: JSON.parse(row.input_schema_json) as unknown }),
  };
}

function storedProvenance(row: RankedRow) {
  const provenance = row.provenance ?? undefined;
  return { ...(provenance === undefined ? {} : { provenance }),
    ...(provenance === 'external-mcp' ? { sendsDataOffBox: true as const } : {}),
    ...(row.serverName === null ? {} : { serverName: row.serverName }) };
}

function loadSearchIndex(db: ToolCatalogSqliteDb, engine: ToolSearchEngine): { rows: readonly RankedRow[]; index: ToolSearchIndex } {
  const cached = searchIndexes.get(db);
  if (cached && cached.engine === engine) return cached;
  // rowid order is reseed order, so ties keep registration order exactly as the in-memory catalog does.
  const rows = db.prepare(
    'SELECT rowid, id, description, purpose, source, provenance, server_name AS serverName, keywords, usage_notes AS usageNotes, search_phrases AS encodedPhrases FROM tool_catalog ORDER BY rowid',
  ).all() as readonly (RankedRow & { keywords: string | null; usageNotes: string | null; encodedPhrases: string | null })[];
  const indexed = rows.map(({ encodedPhrases, ...row }) => ({
    ...row, ...storedProvenance(row), searchPhrases: encodedPhrases === null ? [] : JSON.parse(encodedPhrases) as unknown,
  }));
  const loaded = { rows, index: createToolSearchIndex({ rows: indexed }, { engine }), engine };
  searchIndexes.set(db, loaded);
  return loaded;
}

function storedSchema(db: ToolCatalogSqliteDb, rowid: number): unknown {
  const row = db.prepare('SELECT input_schema_json FROM tool_catalog WHERE rowid = ?').get(rowid) as { input_schema_json: string | null };
  return row.input_schema_json === null ? undefined : JSON.parse(row.input_schema_json) as unknown;
}

/**
 * `PROP` §6.1's `search_tools`: candidates only. Matched rows' schemas are read internally to
 * compute bounded signatures, never returned. Never returns an empty-query "everything" page.
 *
 * Any query term can match (a multi-word query still surfaces a tool matching one significant
 * word), and the shared ranker orders the hits. A negative `limit` returns every hit, as SQL
 * `LIMIT -1` did. `engine` swaps the scoring engine and defaults to the built-in BM25F engine.
 *
 * Every row is ranked. If an FTS5 candidate pre-filter over `tool_catalog_fts` is ever added for
 * very large catalogs, the final order must still come from the shared ranker, and the
 * pre-filter's candidate recall must be measured against this exhaustive ranking first.
 */
export function searchToolCatalog(
  { db, query }: { db: ToolCatalogSqliteDb; query: string },
  { limit = DEFAULT_TOOL_SEARCH_LIMIT, engine = bm25fToolSearchEngine }: { limit?: number | undefined; engine?: ToolSearchEngine | undefined } = {},
): readonly ToolCatalogSearchHit[] {
  if (!/[\p{L}\p{N}]/u.test(query)) return [];
  const { rows, index } = loadSearchIndex(db, engine);
  return index.search({ query }, limit < 0 ? {} : { limit }).map(({ index: at, score }) => {
    const row = rows[at]!;
    return { id: row.id, description: toolSearchHitText(row), source: row.source, score, ...storedProvenance(row),
      inputSignature: discoveryInputSignature({ inputSchema: storedSchema(db, row.rowid) }) };
  });
}
