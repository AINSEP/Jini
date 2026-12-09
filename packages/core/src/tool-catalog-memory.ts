import type { ToolMetadata } from './tool-metadata-types.js';

interface CatalogRow { readonly id: string; readonly description: string; readonly inputSchema?: unknown }

/** Independent snapshots for small catalogs. Rank by matched substrings in ID and description,
 * with ties in registration order. No storage or provider dependency.
 * @complexity Linear scan of entry text per term, then O(h log h) to rank h matching entries. */
export function createMemoryCatalog<Row extends CatalogRow>(entries: readonly Row[]) {
  const rows = entries.map(entry => ({ entry: { ...entry }, searchText: `${entry.id} ${entry.description}`.toLowerCase() }));
  const byId = new Map(rows.map(({ entry }) => [entry.id, entry]));
  return {
    search({ query }: { query: string }, { limit = 10, include }: { limit?: number; include?: (id: string) => boolean } = {}) {
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = rows.flatMap(({ entry, searchText }) => {
        if (include && !include(entry.id)) return [];
        const score = terms.length === 0 ? 1 : terms.filter(term => searchText.includes(term)).length;
        if (score === 0) return [];
        const { inputSchema: _schema, ...hit } = entry;
        return [{ ...hit, score }];
      });
      return hits.sort((a, b) => b.score - a.score).slice(0, limit);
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
