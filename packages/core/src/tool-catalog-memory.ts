import { escapeRegExp } from './text/escape.js';
import type { ToolMetadata } from './tool-metadata-types.js';

interface CatalogRow {
  readonly id: string; readonly description: string; readonly inputSchema?: unknown;
  readonly keywords?: string; readonly usageNotes?: string;
}

interface SearchFields {
  readonly legacy: boolean;
  readonly fields: readonly (readonly [string, number])[];
}

function indexSearchFields({ id, description, keywords, usageNotes }: CatalogRow): SearchFields {
  // Legacy rows count a term once even if it occurs in both ID and description.
  if (keywords === undefined && usageNotes === undefined) {
    return { legacy: true, fields: [[`${id} ${description}`.toLowerCase(), 1]] };
  }
  // Mirror the BM25 column weights in packages/registry/src/tool-catalog/sqlite.ts so
  // search-only vocabulary can influence both rankers without being folded into authored prose.
  return { legacy: false, fields: [[id.toLowerCase(), 6], [description.toLowerCase(), 1],
    [(keywords ?? '').toLowerCase(), 4], [(usageNotes ?? '').toLowerCase(), 0.5]] };
}

function compileSearchTerm(text: string) {
  // A short term inside an unrelated word should not collect the full field weight.
  return { text, wordStart: new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp({ text })}`, 'u') };
}

function countMatches(text: string, terms: readonly ReturnType<typeof compileSearchTerm>[], legacy: boolean): number {
  let count = 0;
  for (const term of terms) {
    if (legacy ? text.includes(term.text) : term.wordStart.test(text)) count++;
  }
  return count;
}

/** Independent snapshots for small catalogs. Rank enriched rows by weighted word-prefix evidence,
 * and legacy rows by substring evidence. Ties stay in registration order.
 * No storage or provider dependency.
 * @complexity Linear scan of entry text per term, then O(h log h) to rank h matching entries. */
export function createMemoryCatalog<Row extends CatalogRow>(entries: readonly Row[]) {
  const rows = entries.map(entry => ({ entry: { ...entry }, ...indexSearchFields(entry) }));
  const byId = new Map(rows.map(({ entry }) => [entry.id, entry]));
  return {
    search({ query }: { query: string }, { limit = 10 }: { limit?: number } = {}) {
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean).map(compileSearchTerm);
      const hits = rows.flatMap(({ entry, fields, legacy }) => {
        const score = terms.length === 0 ? 1 : fields.reduce(
          (sum, [text, weight]) => sum + weight * countMatches(text, terms, legacy), 0,
        );
        if (score === 0) return [];
        const { inputSchema: _schema, keywords: _keywords, usageNotes: _notes, ...hit } = entry;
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
