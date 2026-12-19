/**
 * Helpers shared by the library-backed `ToolSearchEngine` adapters. Every adapter receives terms the
 * core ranker already analyzed (split, lowercased, stemmed, with the `=<id>` exact token), so each one
 * hands a library space-joined text plus a tokenizer that only splits on spaces: the library indexes
 * our terms verbatim and never re-tokenizes them. Tokenizing, stopwords, the phrase/NEAR bonus,
 * `matchedTermCoverage` and registration-order ties stay in `@jini-ai/core/tool-search-ranker`.
 */
import type { ToolSearchEngineDocument, ToolSearchEngineHit } from '@jini-ai/core/tool-search-ranker';

/** Library-facing field name for the field at `index`; field names are arbitrary host strings. */
export function engineFieldName(index: number): string {
  return `f${index}`;
}

/** Splits text the adapters built by joining analyzed terms with single spaces. */
export function splitAnalyzedText(text: string): string[] {
  return text.split(' ').filter(term => term.length > 0);
}

/** One field's analyzed terms as the text a library indexes. */
export function joinAnalyzedTerms(terms: readonly string[]): string {
  return terms.join(' ');
}

/** Each document's distinct terms across all fields, by document id. */
export function documentTermSets(documents: readonly ToolSearchEngineDocument[]): ReadonlyMap<number, ReadonlySet<string>> {
  return new Map(documents.map(document => [document.id, new Set(document.fields.flat())]));
}

/** Adds one term's score to a document's running hit, creating the hit on first evidence. */
export function addTermEvidence(hits: Map<number, { score: number; matchedTerms: string[] }>, id: number, score: number, term: string): void {
  const hit = hits.get(id);
  if (hit) {
    hit.score += score;
    hit.matchedTerms.push(term);
  } else {
    hits.set(id, { score, matchedTerms: [term] });
  }
}

/** Distinct, non-empty query terms in request order. */
export function distinctTerms(terms: readonly string[]): string[] {
  return [...new Set(terms.filter(term => term.length > 0))];
}

/** Hits as the port returns them. */
export function toEngineHits(hits: ReadonlyMap<number, { score: number; matchedTerms: string[] }>): ToolSearchEngineHit[] {
  return [...hits].map(([id, { score, matchedTerms }]) => ({ id, score, matchedTerms }));
}
