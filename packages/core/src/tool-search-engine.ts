/**
 * @file The swappable scoring engine behind tool search: types only, no implementation.
 *
 * `@jini-ai/core/tool-search-ranker` owns everything that must not change when the engine does:
 * tokenizing (separators, camelCase, the exact-id token), stemming, query stopwords, the query term
 * bound, the phrase/NEAR bonus, `matchedTermCoverage` and registration-order ties. An engine only
 * scores already-analyzed terms, so a library engine (MiniSearch, Orama, …) can replace the
 * built-in BM25F engine without changing what a query means. Core ships no library engine:
 * MiniSearch, Fuse.js, Orama and SQLite FTS5 adapters live in `@jini-ai/registry/tool-search-engines/*`
 * and are injected, so core depends on no search library.
 */

/** One searchable field, as the engine sees it. Weights multiply that field's evidence. */
export interface ToolSearchEngineField {
  readonly name: string;
  readonly weight: number;
}

/** One catalog row, already analyzed. */
export interface ToolSearchEngineDocument {
  /** Registration position, 0 to n−1. The ranker breaks score ties by it. */
  readonly id: number;
  /**
   * Analyzed terms per field, parallel to the field list and in document order. An engine indexes
   * these terms verbatim: it must not split, lowercase, stem or drop any of them.
   */
  readonly fields: readonly (readonly string[])[];
}

export interface ToolSearchEngineHit {
  readonly id: number;
  /** Higher is better. Must be positive and finite. */
  readonly score: number;
  /** The query terms this document contains, verbatim from the request. */
  readonly matchedTerms: readonly string[];
}

/** An immutable index. Rebuilding means calling {@link ToolSearchEngine.build} again. */
export interface ToolSearchEngineIndex {
  readonly size: number;
  /**
   * Every document containing at least one of `terms`, in any order. No limit is applied here:
   * the ranker adds the phrase/NEAR bonus after scoring, which can reorder hits, so it cuts the
   * list itself.
   */
  search(required: { terms: readonly string[] }): readonly ToolSearchEngineHit[];
}

export interface ToolSearchEngine {
  /** Short stable name for diagnostics and comparisons, e.g. `bm25f`. */
  readonly name: string;
  build(required: {
    fields: readonly ToolSearchEngineField[];
    documents: readonly ToolSearchEngineDocument[];
  }): ToolSearchEngineIndex;
}
