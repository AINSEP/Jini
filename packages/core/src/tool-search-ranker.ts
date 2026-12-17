/**
 * @file The one tool-search ranker. Every Jini tool catalog ranks through this module, so the same
 * rows and the same query give the same order in the in-memory catalog
 * (`@jini-ai/core/tool-catalog-memory`), the registry's SQLite-backed catalog and the MCP command
 * surface.
 *
 * Ranking is BM25F: per-field term frequency, length-normalized and saturated, with IDF over the
 * whole catalog. Two earlier scorers ranked the same catalog differently: SQLite FTS5 `bm25()` with
 * no stemming and poor id splitting, and a word-start counter with no IDF, so the query word "a"
 * matched "ads", "account" and "audience" and a crowd of vendor ad tools outranked the first-party
 * "create campaign" tool. Pure TypeScript, no storage or provider dependency, deterministic: ties
 * keep registration order.
 *
 * A query is plain terms, never syntax, and only its first {@link MAX_QUERY_TERMS} distinct terms
 * count, so a pasted paragraph cannot make one search unbounded.
 */

/** One searchable field of a catalog row. Later fields (`title`, `purpose`, authored `queries`) add here. */
export interface ToolSearchField {
  /** Property read from each row. A missing or non-string value indexes as empty text. */
  readonly key: string;
  readonly weight: number;
  /** Also index the whole lowercased value as one exact-match token (used for ids). */
  readonly exactToken?: boolean;
}

/** Id matches weigh most; authored keywords outweigh prose; usage-note boilerplate weighs least. */
export const TOOL_SEARCH_FIELDS: readonly ToolSearchField[] = [
  { key: 'id', weight: 6, exactToken: true },
  { key: 'description', weight: 1 },
  { key: 'keywords', weight: 4 },
  { key: 'usageNotes', weight: 0.5 },
];

/** BM25 term-frequency saturation. */
export const BM25_K1 = 1.2;
/** BM25 length normalization: 0 ignores field length, 1 normalizes fully. */
export const BM25_B = 0.75;
/** Multiplier when every query term appears in one field, adjacent and in query order. */
export const PHRASE_BOOST = 1.5;
/** Multiplier when every query term appears in one field with at most {@link NEAR_DISTANCE} other words between them. */
export const NEAR_BOOST = 1.35;
export const NEAR_DISTANCE = 4;
/** Distinct query terms considered; the rest of the query is ignored. */
export const MAX_QUERY_TERMS = 16;

/** Dropped from queries (never from documents) unless the query has nothing else. */
export const QUERY_STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'to', 'for', 'of', 'in', 'on', 'at', 'by', 'with', 'from', 'into', 'and', 'or',
  'my', 'me', 'our', 'we', 'us', 'you', 'your', 'i', 'it', 'its', 'this', 'that', 'these', 'those',
  'is', 'are', 'be', 'been', 'was', 'were', 'am', 'do', 'does', 'please', 'can', 'could', 'would',
  'should', 'will', 'some', 'any', 'want', 'need', 'how', 'what',
]);

const EXACT_PREFIX = '=';

/** Unicode letter/number runs, split at camelCase boundaries, lowercased. `resizeCopy` → resize, copy. */
export function splitSearchWords({ text }: { text: string }, _optional: Record<string, never> = {}): string[] {
  const words: string[] = [];
  for (const [run] of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    for (const part of run.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u)) words.push(part.toLowerCase());
  }
  return words;
}

function stripPlural(word: string): string {
  if (word.endsWith('sses')) return word.slice(0, -2);
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('es') && /(?:ch|sh|x|ss|zz)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

function stripVerbSuffix(word: string): string {
  const suffix = /(?:ing|ed)$/.exec(word)?.[0];
  const stem = suffix ? word.slice(0, -suffix.length) : '';
  if (stem.length < 3 || !/[aeiouy]/.test(stem)) return word;
  return stem.endsWith('i') ? `${stem.slice(0, -1)}y` : stem;
}

/**
 * Light English suffix stemmer, applied identically to documents and queries: plurals,
 * `-ed`/`-ing`, doubled final consonants and a final `e`, so campaigns/campaign,
 * paused/pause/pausing and copies/copied/copy meet. Only lowercase ASCII words of three or more
 * letters change; other scripts and words with digits pass through.
 */
export function stemSearchWord({ word }: { word: string }, _optional: Record<string, never> = {}): string {
  if (word.length < 3 || !/^[a-z]+$/.test(word)) return word;
  let stem = stripVerbSuffix(stripPlural(word));
  if (/([^aeioulsz])\1$/.test(stem)) stem = stem.slice(0, -1);
  if (stem.length >= 4 && stem.endsWith('e')) stem = stem.slice(0, -1);
  return stem;
}

interface QueryTerm { readonly text: string; readonly exact: boolean }

/** An id-shaped word (letters, digits and `.` `_` `-` `/` `:`) of two or more parts, as one exact term. */
function exactTokenOf(raw: string): string | undefined {
  const value = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!/^[\p{L}\p{N}._\-/:]+$/u.test(value) || splitSearchWords({ text: value }).length < 2) return undefined;
  return `${EXACT_PREFIX}${value.toLowerCase()}`;
}

function rawQueryTerms(query: string): { words: string[]; exact: string[] } {
  const words: string[] = [];
  const exact: string[] = [];
  for (const raw of query.split(/\s+/)) {
    words.push(...splitSearchWords({ text: raw }));
    const whole = exactTokenOf(raw);
    if (whole) exact.push(whole);
  }
  return { words, exact };
}

/**
 * The query as bounded, distinct, stemmed terms. Stopwords drop out unless every word is one,
 * so "the" still searches for "the" rather than for nothing. A dotted or camelCase word also
 * yields one exact term that matches only a whole id.
 */
export function parseToolSearchQuery({ query }: { query: string }, _optional: Record<string, never> = {}): QueryTerm[] {
  const { words, exact } = rawQueryTerms(query);
  const content = words.filter(word => !QUERY_STOPWORDS.has(word));
  const kept = (content.length > 0 ? content : words).map(word => ({ text: stemSearchWord({ word }), exact: false }));
  const terms = new Map<string, QueryTerm>();
  for (const term of [...kept, ...exact.map(text => ({ text, exact: true }))]) {
    if (terms.size === MAX_QUERY_TERMS) break;
    if (!terms.has(term.text)) terms.set(term.text, term);
  }
  return [...terms.values()];
}

interface IndexedField {
  readonly length: number;
  readonly frequencies: ReadonlyMap<string, number>;
  /** Positions among non-stopword words, so "create a campaign" reads as adjacent. */
  readonly positions: ReadonlyMap<string, readonly number[]>;
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

function indexField(text: string, field: ToolSearchField): IndexedField {
  const words = splitSearchWords({ text });
  const frequencies = new Map<string, number>();
  const positions = new Map<string, number[]>();
  let position = 0;
  for (const word of words) {
    const term = stemSearchWord({ word });
    frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    if (!QUERY_STOPWORDS.has(word)) pushTo(positions, term, position++);
  }
  const whole = field.exactToken ? exactTokenOf(text) : undefined;
  if (whole) frequencies.set(whole, 1);
  return { length: words.length, frequencies, positions };
}

function fieldText(row: Readonly<Record<string, unknown>>, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

/** One ranked row: its registration index, a positive score (higher is better) and term coverage. */
export interface ToolSearchHit {
  readonly index: number;
  readonly score: number;
  /** Share (0–1) of the query's non-exact terms this row matched. */
  readonly matchedTermCoverage: number;
}

export interface ToolSearchIndex {
  readonly size: number;
  /** Rows matching at least one term, best first, ties in registration order. */
  search(required: { query: string }, optional?: { limit?: number | undefined }): ToolSearchHit[];
}

interface Corpus {
  readonly fields: readonly ToolSearchField[];
  readonly documents: readonly (readonly IndexedField[])[];
  readonly averageLengths: readonly number[];
  readonly postings: ReadonlyMap<string, readonly number[]>;
}

function buildCorpus(rows: readonly Readonly<Record<string, unknown>>[], fields: readonly ToolSearchField[]): Corpus {
  const documents = rows.map(row => fields.map(field => indexField(fieldText(row, field.key), field)));
  const averageLengths = fields.map((_field, f) =>
    documents.reduce((sum, document) => sum + document[f]!.length, 0) / Math.max(1, documents.length));
  const postings = new Map<string, number[]>();
  documents.forEach((document, index) => {
    const terms = new Set(document.flatMap(field => [...field.frequencies.keys()]));
    for (const term of terms) pushTo(postings, term, index);
  });
  return { fields, documents, averageLengths, postings };
}

/** Field-weighted, length-normalized frequency of one term in one row (BM25F's pseudo-frequency). */
function weightedFrequency(corpus: Corpus, document: readonly IndexedField[], term: string): number {
  return corpus.fields.reduce((sum, field, f) => {
    const indexed = document[f]!;
    const frequency = indexed.frequencies.get(term) ?? 0;
    if (frequency === 0) return sum;
    // A nonzero frequency means this row's field has words, so the field's average length is positive.
    const norm = 1 - BM25_B + BM25_B * (indexed.length / corpus.averageLengths[f]!);
    return sum + (field.weight * frequency) / norm;
  }, 0);
}

function inverseDocumentFrequency(total: number, containing: number): number {
  return Math.log(1 + (total - containing + 0.5) / (containing + 0.5));
}

/** Smallest window, in non-stopword positions, holding every term; `Infinity` when one is missing. */
function smallestSpan(lists: readonly (readonly number[])[]): number {
  const cursors = lists.map(() => 0);
  let best = Infinity;
  for (;;) {
    const current = lists.map((list, i) => list[cursors[i]!]!);
    best = Math.min(best, Math.max(...current) - Math.min(...current));
    const lowest = current.indexOf(Math.min(...current));
    if (++cursors[lowest]! >= lists[lowest]!.length) return best;
  }
}

function isPhrase(lists: readonly (readonly number[])[]): boolean {
  return lists[0]!.some(start => lists.every((list, offset) => list.includes(start + offset)));
}

function fieldProximity(field: IndexedField, terms: readonly string[]): number {
  const lists = terms.map(term => field.positions.get(term));
  if (lists.some(list => list === undefined)) return 1;
  const present = lists as readonly (readonly number[])[];
  if (isPhrase(present)) return PHRASE_BOOST;
  return smallestSpan(present) - (terms.length - 1) <= NEAR_DISTANCE ? NEAR_BOOST : 1;
}

/** The best phrase/near multiplier over the row's fields; 1 for a single-term query. */
function proximityBoost(document: readonly IndexedField[], terms: readonly string[]): number {
  if (terms.length < 2) return 1;
  return Math.max(...document.map(field => fieldProximity(field, terms)));
}

function scoreTerms(corpus: Corpus, terms: readonly QueryTerm[]): Map<number, { sum: number; matched: number }> {
  const totals = new Map<number, { sum: number; matched: number }>();
  for (const term of terms) {
    const containing = corpus.postings.get(term.text) ?? [];
    const idf = inverseDocumentFrequency(corpus.documents.length, containing.length);
    for (const index of containing) {
      const frequency = weightedFrequency(corpus, corpus.documents[index]!, term.text);
      const total = totals.get(index) ?? { sum: 0, matched: 0 };
      total.sum += (idf * frequency * (BM25_K1 + 1)) / (BM25_K1 + frequency);
      if (!term.exact) total.matched++;
      totals.set(index, total);
    }
  }
  return totals;
}

/**
 * Builds the index once; searches are read-only and may run any number of times.
 * @complexity Build is linear in total row text. A search visits only rows sharing a term with the
 * query, then sorts the h hits in O(h log h).
 */
export function createToolSearchIndex(
  { rows }: { rows: readonly Readonly<Record<string, unknown>>[] },
  { fields = TOOL_SEARCH_FIELDS }: { fields?: readonly ToolSearchField[] } = {},
): ToolSearchIndex {
  const corpus = buildCorpus(rows, fields);
  return {
    size: rows.length,
    search({ query }, { limit } = {}) {
      const terms = parseToolSearchQuery({ query });
      const words = terms.filter(term => !term.exact).map(term => term.text);
      const hits = [...scoreTerms(corpus, terms)].map(([index, { sum, matched }]) => ({
        index,
        score: sum * proximityBoost(corpus.documents[index]!, words),
        // A hit matched some term, and exact terms only come from multi-word input, so `words` is nonempty.
        matchedTermCoverage: matched / words.length,
      }));
      hits.sort((a, b) => b.score - a.score || a.index - b.index);
      return limit === undefined ? hits : hits.slice(0, limit);
    },
  };
}
