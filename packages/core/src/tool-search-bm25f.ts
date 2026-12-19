/**
 * @file The built-in tool-search engine: BM25F over analyzed terms, pure TypeScript, no dependency.
 *
 * Per-field term frequency is length-normalized, weighted and summed into one pseudo-frequency,
 * then saturated once, with IDF over the whole catalog. That is BM25F rather than a weighted sum
 * of per-field BM25 scores (which SQLite FTS5's `bm25()` computes), so repeating a word across
 * fields cannot outscore one strong match.
 */
import type { ToolSearchEngine, ToolSearchEngineDocument, ToolSearchEngineField, ToolSearchEngineHit } from './tool-search-engine.js';

/** BM25 term-frequency saturation. */
export const BM25_K1 = 1.2;
/** BM25 length normalization: 0 ignores field length, 1 normalizes fully. */
export const BM25_B = 0.75;

interface CountedField { readonly length: number; readonly frequencies: ReadonlyMap<string, number> }

interface Corpus {
  readonly weights: readonly number[];
  readonly documents: readonly { readonly id: number; readonly fields: readonly CountedField[] }[];
  readonly averageLengths: readonly number[];
  readonly postings: ReadonlyMap<string, readonly number[]>;
}

function countField(terms: readonly string[]): CountedField {
  const frequencies = new Map<string, number>();
  for (const term of terms) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  return { length: terms.length, frequencies };
}

function buildCorpus(fields: readonly ToolSearchEngineField[], input: readonly ToolSearchEngineDocument[]): Corpus {
  const documents = input.map(({ id, fields: terms }) => ({ id, fields: fields.map((_field, f) => countField(terms[f] ?? [])) }));
  const averageLengths = fields.map((_field, f) =>
    documents.reduce((sum, document) => sum + document.fields[f]!.length, 0) / Math.max(1, documents.length));
  const postings = new Map<string, number[]>();
  documents.forEach((document, position) => {
    for (const term of new Set(document.fields.flatMap(field => [...field.frequencies.keys()]))) {
      const list = postings.get(term);
      if (list) list.push(position); else postings.set(term, [position]);
    }
  });
  return { weights: fields.map(field => field.weight), documents, averageLengths, postings };
}

/** Field-weighted, length-normalized frequency of one term in one document (BM25F's pseudo-frequency). */
function weightedFrequency(corpus: Corpus, fields: readonly CountedField[], term: string): number {
  return fields.reduce((sum, field, f) => {
    const frequency = field.frequencies.get(term) ?? 0;
    if (frequency === 0) return sum;
    // A nonzero frequency means this field has terms, so the field's average length is positive.
    const norm = 1 - BM25_B + BM25_B * (field.length / corpus.averageLengths[f]!);
    return sum + (corpus.weights[f]! * frequency) / norm;
  }, 0);
}

/** BM25 inverse document frequency; always positive, so a term in every row still counts a little. */
function inverseDocumentFrequency(total: number, containing: number): number {
  return Math.log(1 + (total - containing + 0.5) / (containing + 0.5));
}

function scoreTerms(corpus: Corpus, terms: readonly string[]): ToolSearchEngineHit[] {
  const totals = new Map<number, { score: number; matchedTerms: string[] }>();
  for (const term of new Set(terms)) {
    const containing = corpus.postings.get(term) ?? [];
    const idf = inverseDocumentFrequency(corpus.documents.length, containing.length);
    for (const position of containing) {
      const { id, fields } = corpus.documents[position]!;
      const frequency = weightedFrequency(corpus, fields, term);
      const total = totals.get(id) ?? { score: 0, matchedTerms: [] };
      total.score += (idf * frequency * (BM25_K1 + 1)) / (BM25_K1 + frequency);
      total.matchedTerms.push(term);
      totals.set(id, total);
    }
  }
  return [...totals].map(([id, total]) => ({ id, ...total }));
}

/**
 * The default {@link ToolSearchEngine}.
 * @complexity Build is linear in total term count. A search visits only documents sharing a term.
 */
export const bm25fToolSearchEngine: ToolSearchEngine = Object.freeze({
  name: 'bm25f',
  build({ fields, documents }: { fields: readonly ToolSearchEngineField[]; documents: readonly ToolSearchEngineDocument[] }) {
    const corpus = buildCorpus(fields, documents);
    return { size: documents.length, search: ({ terms }: { terms: readonly string[] }) => scoreTerms(corpus, terms) };
  },
});
