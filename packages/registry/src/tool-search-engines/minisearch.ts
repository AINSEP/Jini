/**
 * `ToolSearchEngine` backed by MiniSearch (optional peer `minisearch`). MiniSearch scores with its own
 * BM25+ and the field weights as boosts. Prefix and fuzzy matching are off, so a document matches
 * only on a query term it contains verbatim, as the port requires. Library defaults are kept
 * otherwise: this adapter exists so a benchmark can compare engines, and is not tuned to win.
 *
 * @example createMemoryCatalogStoreFactory({}, { engine: createMiniSearchToolSearchEngine() })
 */
import MiniSearch from 'minisearch';
import type { ToolSearchEngine, ToolSearchEngineIndex } from '@jini-ai/core/tool-search-ranker';

import { engineFieldName, joinAnalyzedTerms, splitAnalyzedText } from './shared.js';

const ID_FIELD = 'documentId';

export function createMiniSearchToolSearchEngine(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): ToolSearchEngine {
  return {
    name: 'minisearch',
    build: ({ fields, documents }): ToolSearchEngineIndex => {
      const names = fields.map((_, index) => engineFieldName(index));
      const index = new MiniSearch<Record<string, string | number>>({
        fields: names, idField: ID_FIELD, tokenize: splitAnalyzedText, processTerm: term => term,
      });
      index.addAll(documents.map(document => Object.fromEntries([
        [ID_FIELD, document.id], ...document.fields.map((terms, field) => [engineFieldName(field), joinAnalyzedTerms(terms)]),
      ])));
      const boost = Object.fromEntries(fields.map((field, position) => [names[position]!, field.weight]));
      return {
        size: documents.length,
        search: ({ terms }) => index.search(joinAnalyzedTerms(terms), { boost, prefix: false, fuzzy: false, combineWith: 'OR' })
          .map(result => ({ id: Number(result.id), score: result.score, matchedTerms: result.queryTerms })),
      };
    },
  };
}
