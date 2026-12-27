import type { BrowseMemory, MemoryHit, MemorySearch, MemorySummary } from './index.js';
import type { MemoryFieldDefinition } from './field-types.js';
import { fieldFilters, fieldSort } from './field-query.js';
import type { MemorySqliteDb } from './sqlite.js';
import { appScope, browseOffset, queryTerms, resultLimit, type QueryTerms } from './validation.js';
import { QUALIFIED_ACCESS_SQL, accessValues } from './access.js';

const SNIPPET = "substr(snippet(mem_search, -1, '', '', '…', 24), 1, 500)";
const FALLBACK_SNIPPET = "substr(CASE WHEN n.type = 'procedure' THEN n.steps ELSE n.body END, 1, 500)";
const ALL_WORDS = 'CASE WHEN n.record_key IN (SELECT rowid FROM mem_search WHERE mem_search MATCH ?) THEN 0 ELSE 1 END';

function keywordQuery(terms: QueryTerms | undefined) {
  if (!terms) return { source: 'mem_records n', match: '', snippet: FALLBACK_SNIPPET, rank: '', bindings: [] };
  return {
    source: 'mem_search JOIN mem_records n ON n.record_key = mem_search.rowid',
    match: ' AND mem_search MATCH ?',
    snippet: SNIPPET,
    rank: `${ALL_WORDS}, bm25(mem_search, 0, 8, 1, 4, 6), `,
    bindings: [terms.any],
  };
}

function deletionFilter(deleted: BrowseMemory['deleted']): string {
  if (deleted === 'all') return '';
  return deleted ? ' AND n.deleted_at IS NOT NULL' : ' AND n.deleted_at IS NULL';
}

function buildOrdering(opts: MemorySearch, lookup: (name: string) => MemoryFieldDefinition | undefined, terms: QueryTerms | undefined) {
  if (opts.sort !== undefined) return { ...fieldSort(opts.sort, lookup), bindings: [] };
  const scope = appScope(opts.appId ?? null);
  const { rank } = keywordQuery(terms);
  return {
    order: `CASE WHEN n.app_id IS NULL OR n.app_id = ? THEN 0 ELSE 1 END, ${rank}n.updated_at DESC, n.type, n.id`,
    join: { sql: '', bindings: [] },
    bindings: terms ? [scope, terms.all] : [scope],
  };
}

export function buildRecordQueries(
  db: MemorySqliteDb,
  lookup: (field: string) => MemoryFieldDefinition | undefined,
  zone: string,
) {
  function query<T>(opts: MemorySearch, withSnippet: boolean, types: readonly string[]): T[] {
    const terms = queryTerms(opts.query);
    const words = keywordQuery(terms);
    const filters = fieldFilters(opts.filters, lookup, zone);
    const ordering = buildOrdering(opts, lookup, terms);
    const projection = withSnippet ? `, ${words.snippet} AS snippet` : '';
    const limit = resultLimit(opts.limit ?? (withSnippet ? 20 : 25));
    const offset = browseOffset(opts.offset ?? 0);
    if (terms?.all === '' || types.length === 0) return [];
    return db.prepare<unknown[], T>(`
      SELECT n.type, n.id, n.title, n.app_id AS appId${projection}
      FROM ${words.source} ${ordering.join.sql}
      WHERE ${QUALIFIED_ACCESS_SQL} AND n.type IN (${types.map(() => '?').join(', ')})${deletionFilter(opts.deleted)}${withSnippet ? ' AND n.replaced_by IS NULL' : ''}${words.match}${filters.sql}
      ORDER BY ${ordering.order} LIMIT ? OFFSET ?
    `).all(...ordering.join.bindings, ...accessValues(opts), ...types, ...words.bindings, ...filters.bindings, ...ordering.bindings, limit, offset);
  }

  return {
    search: (opts: MemorySearch = {}) => query<MemoryHit>(opts, true, ['note', 'procedure']),
    searchTypes: (opts: MemorySearch, types: readonly ('note' | 'procedure' | 'chat')[]) =>
      query<MemoryHit | import('./chats.js').ChatMemoryHit>(opts, true, types),
    chats: (opts: MemorySearch = {}) => query<import('./chats.js').ChatMemoryHit>(opts, true, ['chat']),
    list: (opts: BrowseMemory = {}) => query<MemorySummary>(opts, false, ['note', 'procedure']),
  };
}
