/**
 * `ToolSearchEngine` backed by Fuse.js (optional peer `fuse.js`) in token-search mode, which scores each
 * query word against each indexed word with Fuse's fuzzy matcher and combines them with TF-IDF. The
 * field weights become Fuse key weights; every other option keeps Fuse's default, so this adapter is
 * not tuned to win a benchmark.
 *
 * Fuse is fuzzy by design: "them" can match "theme". Each hit's `matchedTerms` lists the query terms
 * that hit the document on their own, which for Fuse includes fuzzy matches, so its coverage counts
 * near-misses that the exact-match engines would not.
 *
 * @example createMemoryCatalogStoreFactory({}, { engine: createFuseToolSearchEngine() })
 */
import Fuse from 'fuse.js';
import type { ToolSearchEngine, ToolSearchEngineIndex } from '@jini-ai/core/tool-search-ranker';

import { distinctTerms, engineFieldName, joinAnalyzedTerms, splitAnalyzedText } from './shared.js';

type FuseDocument = Record<string, string>;

/** Fuse scores 0 for a perfect match and 1 for none; the port wants higher-is-better and positive. */
function engineScore(fuseScore: number): number {
  return Math.max(1 - fuseScore, Number.EPSILON);
}

/** Query terms per document position, each probed alone. A document can score without any. */
function matchedTermsByPosition(fuse: Fuse<FuseDocument>, documentCount: number, terms: readonly string[]): string[][] {
  const matched = Array.from({ length: documentCount }, (): string[] => []);
  for (const term of terms) {
    for (const { refIndex } of fuse.search(term)) matched[refIndex]!.push(term);
  }
  return matched;
}

export function createFuseToolSearchEngine(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): ToolSearchEngine {
  return {
    name: 'fuse',
    build: ({ fields, documents }): ToolSearchEngineIndex => {
      const fuse = new Fuse<FuseDocument>(
        documents.map(document => Object.fromEntries(document.fields.map((terms, field) => [engineFieldName(field), joinAnalyzedTerms(terms)]))),
        {
          keys: fields.map((field, index) => ({ name: engineFieldName(index), weight: field.weight })),
          useTokenSearch: true, tokenize: splitAnalyzedText, includeScore: true,
        },
      );
      return {
        size: documents.length,
        search: ({ terms }) => {
          const queryTerms = distinctTerms(terms);
          if (queryTerms.length === 0) return [];
          const matched = matchedTermsByPosition(fuse, documents.length, queryTerms);
          // includeScore is set, so Fuse always reports a score.
          return fuse.search(joinAnalyzedTerms(queryTerms)).map(({ refIndex, score }) => ({
            id: documents[refIndex]!.id, score: engineScore(score!), matchedTerms: matched[refIndex]!,
          }));
        },
      };
    },
  };
}
