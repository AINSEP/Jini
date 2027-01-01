/**
 * @file The one tool-search ranker. Every Jini tool catalog ranks through this module, so the same
 * rows and the same query give the same order in the in-memory catalog
 * (`@jini-ai/core/tool-catalog-memory`), the registry's SQLite-backed catalog and the MCP command
 * surface.
 *
 * This module owns what a query means: tokenizing, stemming, query stopwords, the term bound, the
 * phrase/NEAR bonus, `matchedTermCoverage` and registration-order ties. Scoring is delegated to a
 * {@link ToolSearchEngine} (`./tool-search-engine.ts`); the built-in default is BM25F
 * (`./tool-search-bm25f.ts`), and a host may inject another. Two earlier scorers ranked the same
 * catalog differently: SQLite FTS5 `bm25()` with no stemming and poor id splitting, and a
 * word-start counter with no IDF, so the query word "a" matched "ads", "account" and "audience" and
 * a crowd of vendor ad tools outranked the first-party "create campaign" tool. Deterministic for a
 * deterministic engine: ties keep registration order.
 *
 * A query is plain terms, never syntax, and only its first {@link MAX_QUERY_TERMS} distinct terms
 * count, so a pasted paragraph cannot make one search unbounded.
 */

import type { ToolMetadata } from './tool-metadata-types.js';
import { stemmer } from 'stemmer';
import { bm25fToolSearchEngine } from './tool-search-bm25f.js';
import type { ToolSearchEngine, ToolSearchEngineHit, ToolSearchEngineIndex } from './tool-search-engine.js';

export interface ToolCatalogProvenance {
  readonly provenance?: 'first-party' | 'plugin' | 'external-mcp';
  readonly serverName?: string;
  readonly sendsDataOffBox?: true;
}

export function catalogProvenance(source: string, metadata?: ToolMetadata): ToolCatalogProvenance {
  const remote = metadata?.mcpSource;
  // A plugin can install a remote server. Its invocations still leave the host.
  if (remote) return { provenance: 'external-mcp', serverName: remote.host === 'unknown' ? remote.id : remote.host, sendsDataOffBox: true };
  if (source === 'external-mcp') return { provenance: source, sendsDataOffBox: true };
  return { provenance: source === 'plugin' ? 'plugin' : 'first-party' };
}

function provenanceWeight(row: object): number {
  // A small relative bonus can resolve close matches at any score scale.
  return 'provenance' in row && row.provenance === 'first-party' ? 1.05 : 1;
}

export { BM25_B, BM25_K1, bm25fToolSearchEngine } from './tool-search-bm25f.js';
export type {
  ToolSearchEngine, ToolSearchEngineDocument, ToolSearchEngineField, ToolSearchEngineHit, ToolSearchEngineIndex,
} from './tool-search-engine.js';

/** One searchable field of a catalog row. */
export interface ToolSearchField {
  /** Property read from each row. A missing or non-string value indexes as empty text. */
  readonly key: string;
  readonly weight: number;
  /** Also index the whole lowercased value as one exact-match token (used for ids). */
  readonly exactToken?: boolean;
  /** Index only the text before the first tool-description section (`Use when:` … `Fails when:`). */
  readonly leadOnly?: boolean;
}

/** Purpose outweighs long prose; legacy rows still match on their description and vocabulary.
 * A sectioned description indexes only its lead: "Don't use when" and "Arguments" name neighbouring
 * tools, so indexing them let a rewritten tool win its siblings' queries (phase-0 tool-search gate,
 * 2026-12-19). Describe and hit text still carry the full description. */
export const TOOL_SEARCH_FIELDS: readonly ToolSearchField[] = [
  { key: 'id', weight: 6, exactToken: true },
  { key: 'purpose', weight: 3 },
  { key: 'description', weight: 1, leadOnly: true },
  { key: 'keywords', weight: 4 },
  { key: 'usageNotes', weight: 0.5 },
];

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
  'should', 'will', 'some', 'any', 'want', 'need', 'how', 'what', 'whats',
]);

const EXACT_PREFIX = '=';

/** `n't` stays part of its word, so "isn't", "isn’t" and "isnt" are one term. */
const NEGATION = /(?<=\p{L})(n)['’](t)(?![\p{L}\p{N}])/giu;
/** The other English contraction and possessive endings add no meaning: "site's" → site, "what's" → what. */
const CONTRACTION_ENDING = /(?<=\p{L})['’](?:s|re|ve|ll|d|m)(?![\p{L}\p{N}])/giu;

/** Unicode letter/number runs, split at camelCase boundaries, lowercased. `resizeCopy` → resize, copy.
 * English contractions read as one word first, or "isn't" would index as "isn" and "t". */
export function splitSearchWords({ text }: { text: string }, _optional: Record<string, never> = {}): string[] {
  const words: string[] = [];
  const joined = text.replace(NEGATION, '$1$2').replace(CONTRACTION_ENDING, '');
  for (const [run] of joined.matchAll(/[\p{L}\p{N}]+/gu)) {
    for (const part of run.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u)) words.push(part.toLowerCase());
  }
  return words;
}

/** Shorter stems collide with abbreviations: Porter takes "added" and "adding" to "ad". */
const MIN_STEM_LENGTH = 3;

/**
 * Porter stemming (the pinned `stemmer` package), applied identically to documents and queries, so
 * campaigns/campaign and paused/pause/pausing meet. Returns the word lowercased. Left unstemmed:
 * words of three letters or fewer (ads, aws, tls), words with digits (oauth2), words outside ASCII
 * letters, and any word whose stem would be shorter than three letters, so "added" never meets "ad".
 * Case never changes the result: search is case-insensitive, and a rule that left all-caps words
 * unstemmed would part "CORS" in a description from the query "cors", which stems to "cor".
 */
export function stemSearchWord({ word }: { word: string }, _optional: Record<string, never> = {}): string {
  const lower = word.toLowerCase();
  if (lower.length <= 3 || !/^[a-z]+$/.test(lower)) return lower;
  // Accessibility guidance is about usability. Porter otherwise merges it with access control.
  if (/^accessib(?:le|ly|ilit(?:y|ies))$/.test(lower)) return 'accessibility';
  const stem = stemmer(lower);
  return stem.length < MIN_STEM_LENGTH ? lower : stem;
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

interface AnalyzedField {
  /** Engine terms in document order: stemmed words, then the exact-id token when there is one. */
  readonly terms: readonly string[];
  /** Positions among non-stopword words, so "create a campaign" reads as adjacent. */
  readonly positions: ReadonlyMap<string, readonly number[]>;
}

function analyzeField(text: string, field: ToolSearchField): AnalyzedField {
  const terms: string[] = [];
  const positions = new Map<string, number[]>();
  let position = 0;
  for (const word of splitSearchWords({ text })) {
    const term = stemSearchWord({ word });
    terms.push(term);
    if (QUERY_STOPWORDS.has(word)) continue;
    const list = positions.get(term);
    if (list) list.push(position); else positions.set(term, [position]);
    position++;
  }
  const whole = field.exactToken ? exactTokenOf(text) : undefined;
  if (whole) terms.push(whole);
  return { terms, positions };
}

/** The section headings `checkToolDescription` (`./tool-description.ts`) requires, in any order. */
const DESCRIPTION_SECTION = /^[ \t]*(?:Use when|Don't use when|Arguments|Returns|Side effects|Fails when):/m;

function fieldText(row: object, { key, leadOnly }: ToolSearchField): string {
  const value = (row as Readonly<Record<string, unknown>>)[key];
  if (typeof value !== 'string') return '';
  return leadOnly ? toolSearchDescriptionLead({ description: value }) : value;
}

/** Shared boundary for indexing structured descriptions and their separate vocabulary. */
export function toolSearchDescriptionLead({ description }: { description: string }): string {
  const section = description.search(DESCRIPTION_SECTION);
  return section < 0 ? description : description.slice(0, section);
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
  /** The engine that scores this index, e.g. `bm25f`. */
  readonly engine: string;
  /** Rows matching at least one term, best first, ties in registration order. */
  search(required: { query: string }, optional?: { limit?: number | undefined }): ToolSearchHit[];
}

/** Smallest window, in non-stopword positions, holding every term. */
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

function fieldProximity(field: AnalyzedField, terms: readonly string[]): number {
  const lists = terms.map(term => field.positions.get(term));
  if (lists.some(list => list === undefined)) return 1;
  const present = lists as readonly (readonly number[])[];
  if (isPhrase(present)) return PHRASE_BOOST;
  return smallestSpan(present) - (terms.length - 1) <= NEAR_DISTANCE ? NEAR_BOOST : 1;
}

/** The best phrase/near multiplier over the row's fields; 1 for a single-term query. */
function proximityBoost(document: readonly AnalyzedField[], terms: readonly string[]): number {
  if (terms.length < 2) return 1;
  return Math.max(...document.map(field => fieldProximity(field, terms)));
}

/** A plugin guide gives way only to the best full-coverage tools; weaker ones must not bury it. */
const GUIDANCE_YIELDS_TO = 2;

function deferPluginGuidance(hits: ToolSearchHit[], guidance: ReadonlySet<number>): ToolSearchHit[] {
  const tools = hits.flatMap((hit, rank) => hit.matchedTermCoverage === 1 && !guidance.has(hit.index) ? [rank] : []);
  const lastTool = tools.slice(0, GUIDANCE_YIELDS_TO).at(-1) ?? -1;
  if (lastTool < 1) return hits;
  const preceding = hits.slice(0, lastTool + 1);
  const deferred = preceding.filter(hit => guidance.has(hit.index));
  return deferred.length === 0 ? hits : [
    ...preceding.filter(hit => !guidance.has(hit.index)), ...deferred, ...hits.slice(lastTool + 1),
  ];
}

interface SearchIntent {
  readonly examples: readonly (readonly string[])[];
  readonly vocabulary: string;
}

function searchIntent(row: object): SearchIntent {
  const examples = 'searchPhrases' in row && Array.isArray(row.searchPhrases) ? row.searchPhrases : [];
  return {
    examples: examples.filter((phrase): phrase is string => typeof phrase === 'string' && phrase.length <= 512)
      .map(phrase => splitSearchWords({ text: phrase })),
    vocabulary: ` ${splitSearchWords({ text: fieldText(row, { key: 'keywords', weight: 0 }) }).join(' ')} `,
  };
}

/** Authored examples retain the question's intent even when its main noun is common. */
function resemblesExample(example: readonly string[], query: readonly string[], terms: readonly string[]): boolean {
  const sample = ` ${example.join(' ')} `;
  if (sample.startsWith(` ${query.join(' ')} `)) return true;
  if (terms.length < 2) return false;
  const framing = new Set(query.filter(word => QUERY_STOPWORDS.has(word) && example.includes(word)));
  const content = new Set(example.map(word => stemSearchWord({ word })));
  return framing.size >= 2 && terms.every(term => content.has(term));
}

function intentBoost(intent: SearchIntent, query: readonly string[], terms: readonly string[]): number {
  if (query.length < 2) return 1;
  if (intent.examples.some(example => resemblesExample(example, query, terms))) return 1.75;
  // For requests reduced to a single term, keep a literal multiword match in declared vocabulary.
  return terms.length === 1 && intent.vocabulary.includes(` ${query.join(' ')} `) ? 1.75 : 1;
}

function rankHits(
  engineIndex: ToolSearchEngineIndex, documents: readonly (readonly AnalyzedField[])[], query: string,
  weights: readonly number[], intents: readonly SearchIntent[], filterCommon: boolean,
): ToolSearchHit[] {
  const terms = parseToolSearchQuery({ query });
  const words = terms.filter(term => !term.exact).map(term => term.text);
  const literal = query.length <= 512 ? splitSearchWords({ text: query }) : [];
  const raw = engineIndex.search({ terms: terms.map(term => term.text) });
  const hits = raw.map(({ id, score, matchedTerms }) => {
    // A hit matched some term, and exact terms only come from multi-word input, so `words` is nonempty.
    const matchedTermCoverage = matchedTerms.filter(term => words.includes(term)).length / words.length;
    const coverageWeight = words.length > 2 ? (1 + matchedTermCoverage) / 2 : 1;
    return {
      index: id, matchedTermCoverage,
      score: score * proximityBoost(documents[id]!, words) * intentBoost(intents[id]!, literal, words) * coverageWeight,
    };
  });
  hits.sort((a, b) => b.score * weights[b.index]! - a.score * weights[a.index]! || a.index - b.index);
  if (!filterCommon || words.length < 2) return hits;
  return relevantHits(hits, raw, documents);
}

// A shared action at the start of many tool names or descriptions is weak evidence.
// Repeating a subject in unrelated fields does not make it an action.
function commonAction(documents: readonly (readonly AnalyzedField[])[], raw: readonly ToolSearchEngineHit[]) {
  const counts = new Map<string, number>();
  return raw.some(({ id, matchedTerms }) => documents[id]!.some(({ positions }, field) => {
    if (positions.size < 2) return false;
    const term = matchedTerms.find(word => positions.get(word)?.[0] === 0);
    if (term === undefined) return false;
    const key = field + ':' + term;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count > documents.length / 2 && count > 1;
  }));
}

function relevantHits(hits: ToolSearchHit[], raw: readonly ToolSearchEngineHit[], documents: readonly (readonly AnalyzedField[])[]): ToolSearchHit[] {
  // Keep common-only searches usable, and keep corroborating matches on more than one term.
  // Shared action prefixes alone do not identify the requested object. Sparse prose
  // can still be useful when no tool describes the whole request.
  if (!commonAction(documents, raw)) return hits;
  const complete = hits.some(hit => hit.matchedTermCoverage === 1);
  if (!complete && raw.some(hit => hit.matchedTerms.length > 1)) return hits;
  const frequency = new Map<string, number>();
  const singles = new Map<number, string>();
  for (const { id, matchedTerms } of raw) {
    for (const term of matchedTerms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    if (matchedTerms.length === 1) singles.set(id, matchedTerms[0]!);
  }
  return hits.filter(hit => {
    const term = singles.get(hit.index);
    return term === undefined || (frequency.get(term) ?? 0) <= documents.length / 2;
  });
}

/** Keep partial matches when no strong answer exists. Remove only a weak tail behind a complete hit. */
function removeWeakTail(hits: ToolSearchHit[], query: string, documents: readonly (readonly AnalyzedField[])[]): ToolSearchHit[] {
  const best = hits[0];
  if (best?.matchedTermCoverage !== 1) return hits;
  const words = parseToolSearchQuery({ query }).filter(term => !term.exact);
  return hits.filter(hit => {
    if (hit.score >= best.score / 5 || hit.matchedTermCoverage === 1) return true;
    if (words.length !== 2) return hit.matchedTermCoverage >= 0.5;
    // A single shared word can be half the query but incidental in a long description.
    // Keep it when it also covers at least half of an indexed field.
    return documents[hit.index]!.some(field =>
      field.positions.size <= 2 && words.some(word => field.positions.has(word.text)));
  });
}

/** Retain function words here: dropping them first would turn an exact question into a generic query. */
function searchPhraseKey(value: string): string {
  if (value.length > 512) return '';
  const words = splitSearchWords({ text: value });
  return words.length > 1 ? words.join(' ') : '';
}

function indexSearchPhrases(rows: readonly object[]): ReadonlyMap<string, ReadonlySet<number>> {
  const phrases = new Map<string, Set<number>>();
  rows.forEach((row, index) => {
    if (!('searchPhrases' in row) || !Array.isArray(row.searchPhrases)) return;
    for (const phrase of row.searchPhrases) {
      const key = typeof phrase === 'string' ? searchPhraseKey(phrase) : '';
      if (!key) continue;
      const matches = phrases.get(key) ?? new Set<number>();
      matches.add(index);
      phrases.set(key, matches);
    }
  });
  return phrases;
}

function prioritizeSearchPhrases(hits: ToolSearchHit[], matches: ReadonlySet<number>, weights: readonly number[]): ToolSearchHit[] {
  const byIndex = new Map(hits.map(hit => [hit.index, hit]));
  const topScore = (hits[0]?.score ?? 0) * (weights[hits[0]?.index ?? 0] ?? 1);
  const exact = [...matches].map(index => ({
    index, score: Math.max(byIndex.get(index)?.score ?? 0, (topScore + 1) / weights[index]!), matchedTermCoverage: 1,
  }));
  return [...exact, ...hits.filter(hit => !matches.has(hit.index))];
}

/**
 * Analyzes the rows once and builds the engine's index; searches are read-only and may run any
 * number of times. The engine defaults to the built-in BM25F engine.
 * @complexity Analysis is linear in total row text; search cost is the engine's, plus sorting h hits
 * in O(h log h). Intent matching also visits each hit's authored examples.
 */
export function createToolSearchIndex(
  { rows }: { rows: readonly object[] },
  { fields = TOOL_SEARCH_FIELDS, engine = bm25fToolSearchEngine }: {
    fields?: readonly ToolSearchField[] | undefined; engine?: ToolSearchEngine | undefined;
  } = {},
): ToolSearchIndex {
  const documents = rows.map(row => fields.map(field => analyzeField(fieldText(row, field), field)));
  const weights = rows.map(provenanceWeight);
  const intents = rows.map(searchIntent);
  const phrases = indexSearchPhrases(rows);
  const filterCommon = engine === bm25fToolSearchEngine || engine.name === 'sqlite-fts5';
  // Guidance has a designated id namespace. Plugin-contributed action tools are real tools.
  const guidance = new Set(rows.flatMap((row, index) =>
    fieldText(row, { key: 'id', weight: 0 }).startsWith('agent_plugin_') ? [index] : []));
  const engineIndex = engine.build({
    fields: fields.map(({ key, weight }) => ({ name: key, weight })),
    documents: documents.map((document, id) => ({ id, fields: document.map(field => field.terms) })),
  });
  return {
    size: rows.length,
    engine: engine.name,
    search({ query }: { query: string }, { limit }: { limit?: number | undefined } = {}) {
      const matches = phrases.get(searchPhraseKey(query));
      const ranked = rankHits(engineIndex, documents, query, weights, intents, filterCommon);
      const useful = filterCommon ? removeWeakTail(ranked, query, documents) : ranked;
      const lexical = guidance.size === 0 ? useful : deferPluginGuidance(useful, guidance);
      const hits = matches === undefined ? lexical : prioritizeSearchPhrases(lexical, matches, weights);
      return limit === undefined ? hits : hits.slice(0, limit);
    },
  };
}
