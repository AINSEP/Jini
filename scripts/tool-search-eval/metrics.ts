/**
 * Pure scoring for the tool-search benchmark. Every number here is computed by the runner from the
 * engine's ranked ids, never from an engine's own score or matched-term claims, so engines that
 * report evidence differently are still judged by one rule.
 */
import type { EvalQuery, EvalTool, QueryKind } from './types.js';

/** What one engine returned for one query, plus its wall-clock time. */
export interface QueryOutcome {
  readonly app: string;
  readonly query: EvalQuery;
  readonly rankedIds: readonly string[];
  readonly latencyMs: number;
  /** Share of the query's terms the top hit's own text covers; null when there is no hit. */
  readonly topHitCoverage: number | null;
}

export interface MetricSummary {
  /** Queries in this group. */
  readonly n: number;
  /** Queries with at least one expected tool (the denominator of top1, recall5, hit5, mrr10). */
  readonly positives: number;
  readonly top1: number | null;
  readonly recall5: number | null;
  readonly hit5: number | null;
  readonly mrr10: number | null;
  /** Positive queries with labeled siblings: the denominator of wrongSiblingTop1. */
  readonly withSiblings: number;
  readonly wrongSiblingTop1: number | null;
  /** Unsupported queries: the denominator of the two rates below. */
  readonly unsupported: number;
  /** Unsupported queries whose top hit covers at least the threshold share of query terms. */
  readonly noMatchFalsePositive: number | null;
  /** Unsupported queries that returned any hit at all. */
  readonly unsupportedAnyHit: number | null;
}

// Function words carry no intent; counting them would let any tool "cover" half a short query.
const STOPWORDS = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'in', 'on', 'at', 'by', 'and', 'or', 'with',
  'from', 'into', 'as', 'is', 'be', 'it', 'its', 'this', 'that', 'these', 'those', 'my', 'our', 'your', 'me',
  'i', 'we', 'all', 'some', 'any', 'so', 'up', 'out', 'can', 'please']);

/** Lowercased words; snake_case, kebab-case and camelCase ids split into their words. */
export function tokenize(text: string): string[] {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

export function queryTerms(query: string): string[] {
  return [...new Set(tokenize(query).filter(term => !STOPWORDS.has(term)))];
}

/**
 * Crude, engine-neutral match: a tool word starts with the term ("camp" ~ "campaign"), or the term
 * starts with a tool word of 4+ letters ("campaigns" ~ "campaign"). Deliberately simple so no
 * engine's stemmer is privileged.
 */
function termCovered(term: string, words: ReadonlySet<string>): boolean {
  for (const word of words) {
    if (word.startsWith(term) || (word.length >= 4 && term.startsWith(word))) return true;
  }
  return false;
}

export function toolWords(tool: EvalTool): Set<string> {
  return new Set(tokenize([tool.id, tool.title ?? '', tool.description, tool.keywords ?? ''].join(' ')));
}

/** Share of distinct non-stopword query terms found in the tool's id, title, description and keywords. */
export function coverage(query: string, words: ReadonlySet<string>): number {
  const terms = queryTerms(query);
  if (terms.length === 0) return 0;
  return terms.filter(term => termCovered(term, words)).length / terms.length;
}

function ratio(count: number, total: number): number | null {
  return total === 0 ? null : count / total;
}

function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function relevantIds(query: EvalQuery): Set<string> {
  return new Set([...query.expected, ...(query.acceptable ?? [])]);
}

function reciprocalRank(outcome: QueryOutcome): number {
  const relevant = relevantIds(outcome.query);
  const rank = outcome.rankedIds.slice(0, 10).findIndex(id => relevant.has(id));
  return rank < 0 ? 0 : 1 / (rank + 1);
}

function recallAt5(outcome: QueryOutcome): number {
  const top5 = new Set(outcome.rankedIds.slice(0, 5));
  return outcome.query.expected.filter(id => top5.has(id)).length / outcome.query.expected.length;
}

function positiveMetrics(positives: readonly QueryOutcome[]) {
  const top1Hits = positives.filter(o => o.rankedIds[0] !== undefined && relevantIds(o.query).has(o.rankedIds[0]));
  const hit5 = positives.filter(o => o.rankedIds.slice(0, 5).some(id => relevantIds(o.query).has(id)));
  const withSiblings = positives.filter(o => (o.query.siblings ?? []).length > 0);
  const wrongSibling = withSiblings.filter(o => o.rankedIds[0] !== undefined && (o.query.siblings ?? []).includes(o.rankedIds[0]));
  return {
    positives: positives.length,
    top1: ratio(top1Hits.length, positives.length),
    recall5: mean(positives.map(recallAt5)),
    hit5: ratio(hit5.length, positives.length),
    mrr10: mean(positives.map(reciprocalRank)),
    withSiblings: withSiblings.length,
    wrongSiblingTop1: ratio(wrongSibling.length, withSiblings.length),
  };
}

function unsupportedMetrics(unsupported: readonly QueryOutcome[], fpThreshold: number) {
  const falsePositives = unsupported.filter(o => o.topHitCoverage !== null && o.topHitCoverage >= fpThreshold);
  const anyHit = unsupported.filter(o => o.rankedIds.length > 0);
  return {
    unsupported: unsupported.length,
    noMatchFalsePositive: ratio(falsePositives.length, unsupported.length),
    unsupportedAnyHit: ratio(anyHit.length, unsupported.length),
  };
}

/** Aggregate one group of outcomes; a rate with an empty denominator is null, never 0. */
export function summarize(outcomes: readonly QueryOutcome[], { fpThreshold }: { fpThreshold: number }): MetricSummary {
  return {
    n: outcomes.length,
    ...positiveMetrics(outcomes.filter(o => o.query.expected.length > 0)),
    ...unsupportedMetrics(outcomes.filter(o => o.query.expected.length === 0), fpThreshold),
  };
}

/** Nearest-rank percentile; 0 for an empty sample. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

export function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    groups.set(name, [...(groups.get(name) ?? []), item]);
  }
  return groups;
}

export function byKind(outcomes: readonly QueryOutcome[], kinds: readonly QueryKind[], options: { fpThreshold: number }) {
  const groups = groupBy(outcomes, o => o.query.kind);
  return Object.fromEntries(kinds.filter(kind => groups.has(kind)).map(kind => [kind, summarize(groups.get(kind) ?? [], options)]));
}
