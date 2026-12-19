/**
 * `ToolSearchEngine` backed by Orama (optional peer `@orama/orama`), using Orama's BM25 with the field
 * weights as boosts and a tokenizer that keeps the ranker's analyzed terms whole. Orama's other
 * defaults are kept, so this adapter is not tuned to win a benchmark.
 *
 * Orama matches term prefixes ("theme" also finds "themes"), and its `exact` option re-splits terms
 * such as `=theme.set`, so neither gives the whole-term matching the port requires. The adapter
 * therefore runs one Orama search per query term, keeps the documents that contain that term
 * verbatim, and adds the per-term scores, as BM25 itself adds evidence across query terms. A
 * document that holds both a term and a longer word starting with it still carries Orama's
 * evidence for both.
 *
 * @example createMemoryCatalogStoreFactory({}, { engine: createOramaToolSearchEngine() })
 */
import { create, insertMultiple, search, type AnyOrama, type Results, type TypedDocument } from '@orama/orama';
import type { ToolSearchEngine, ToolSearchEngineDocument, ToolSearchEngineIndex } from '@jini-ai/core/tool-search-ranker';

import { addTermEvidence, distinctTerms, documentTermSets, engineFieldName, joinAnalyzedTerms, splitAnalyzedText, toEngineHits } from './shared.js';

type OramaResults = Results<TypedDocument<AnyOrama>>;

function createOramaIndex(fieldCount: number, documents: readonly ToolSearchEngineDocument[]): AnyOrama {
  const schema = Object.fromEntries(Array.from({ length: fieldCount }, (_, index) => [engineFieldName(index), 'string' as const]));
  const orama = create({
    schema,
    components: { tokenizer: { language: 'english', normalizationCache: new Map(), tokenize: splitAnalyzedText } },
  }) as AnyOrama;
  const inserted: unknown = insertMultiple(orama, documents.map(document => Object.fromEntries([
    ['id', String(document.id)], ...document.fields.map((terms, field) => [engineFieldName(field), joinAnalyzedTerms(terms)]),
  ])));
  if (inserted instanceof Promise) throw new Error('Orama tool search engine: insertMultiple returned a Promise; this adapter needs Orama\'s synchronous build, so check the installed @orama/orama version and components.');
  return orama;
}

function searchTerm(orama: AnyOrama, term: string, request: { properties: string[]; boost: Record<string, number>; limit: number }): OramaResults {
  const results: unknown = search(orama, { term, threshold: 1, ...request });
  if (results instanceof Promise) throw new Error('Orama tool search engine: search returned a Promise; this adapter needs Orama\'s synchronous search, so check the installed @orama/orama version and components.');
  return results as OramaResults;
}

export function createOramaToolSearchEngine(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): ToolSearchEngine {
  return {
    name: 'orama',
    build: ({ fields, documents }): ToolSearchEngineIndex => {
      const orama = createOramaIndex(fields.length, documents);
      const termSets = documentTermSets(documents);
      const properties = fields.map((_, index) => engineFieldName(index));
      const boost = Object.fromEntries(fields.map((field, index) => [engineFieldName(index), field.weight]));
      const request = { properties, boost, limit: Math.max(documents.length, 1) };
      return {
        size: documents.length,
        search: ({ terms }) => {
          const hits = new Map<number, { score: number; matchedTerms: string[] }>();
          for (const term of distinctTerms(terms)) {
            for (const hit of searchTerm(orama, term, request).hits) {
              const id = Number(hit.id);
              if (termSets.get(id)!.has(term)) addTermEvidence(hits, id, hit.score, term);
            }
          }
          return toEngineHits(hits);
        },
      };
    },
  };
}
