import { createToolSearchIndex, type ToolSearchEngine } from './tool-search-ranker.js';
import { DEFAULT_TOOL_SEARCH_LIMIT, toolSearchHitText } from './tool-search-presentation.js';
import type { ToolMetadata } from './tool-metadata-types.js';

interface CatalogRow {
  readonly id: string; readonly description: string; readonly inputSchema?: unknown;
  readonly purpose?: string;
  readonly searchPhrases?: readonly string[];
  readonly keywords?: string; readonly usageNotes?: string;
}

/** Independent snapshots, ranked by the shared BM25F ranker (`@jini-ai/core/tool-search-ranker`) over
 * id, purpose, description, keywords and usage notes, so this catalog and the registry's SQLite catalog order
 * the same rows identically. Ties stay in registration order. A blank query lists every entry in
 * registration order with score 1. No storage or provider dependency. `engine` swaps the scoring
 * engine and defaults to the built-in BM25F engine.
 * @complexity Index built once per snapshot; a search visits rows sharing a query term, then sorts the hits. */
export function createMemoryCatalog<Row extends CatalogRow>(
  entries: readonly Row[], { engine }: { engine?: ToolSearchEngine | undefined } = {},
) {
  const rows = entries.map(entry => ({ ...entry }));
  const index = createToolSearchIndex({ rows }, { engine });
  const byId = new Map(rows.map(entry => [entry.id, entry]));
  const hitOf = (entry: Row, score: number) => {
    const { inputSchema: _schema, keywords: _keywords, usageNotes: _notes, searchPhrases: _phrases, purpose, ...hit } = entry;
    return { ...hit, description: toolSearchHitText({ purpose, description: entry.description }), score };
  };
  return {
    search({ query }: { query: string }, { limit = DEFAULT_TOOL_SEARCH_LIMIT }: { limit?: number } = {}) {
      if (!/\S/.test(query)) return rows.slice(0, limit).map(entry => hitOf(entry, 1));
      return index.search({ query }, { limit }).map(({ index: at, score }) => hitOf(rows[at]!, score));
    },
    describe: ({ id }: { id: string }) => byId.get(id) ?? null,
  };
}

export interface SearchEnricher {
  indexedDescription(required: { id: string; description: string; metadata?: ToolMetadata }, optional: { includeDoc2query: boolean }): string;
  authoredDescription(required: { description: string }): string;
}

/** Host vocabulary and boundary marker are required; no product dictionary ships here.
 * Registered search metadata takes precedence over legacy dictionaries. The marker and question
 * switch remain host-controlled so an index migration cannot silently change authored copy. */
export function createSearchEnricher(required: {
  marker: string;
  keywords: Readonly<Record<string, string>>;
  questions: Readonly<Record<string, readonly string[]>>;
}, _optional: Record<string, never> = {}): SearchEnricher {
  const { marker, keywords, questions } = required;
  if (!marker) throw new Error('search vocabulary marker must not be empty');
  return {
    indexedDescription({ id, description, metadata }, { includeDoc2query }) {
      const search = metadata?.search;
      const vocabulary = search?.keywords ?? ownValue(keywords, id);
      const queries = includeDoc2query ? (search?.queries ?? ownValue(questions, id))?.join(' ') : undefined;
      const tail = [vocabulary, queries].filter(Boolean).join(' ');
      if (!tail) return description;
      return description ? `${description}${marker}${tail}` : tail;
    },
    authoredDescription({ description }) {
      const boundary = description.indexOf(marker);
      return boundary < 0 ? description : description.slice(0, boundary);
    },
  };
}

/** Own-property lookup: inherited object keys (`toString`, `__proto__`) never count as host vocabulary. */
function ownValue<T>(record: Readonly<Record<string, T>>, id: string): T | undefined {
  return Object.hasOwn(record, id) ? record[id] : undefined;
}
