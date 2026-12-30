import { isMaskedValue } from './redaction-patterns.js';

/** A half-open `[start, end)` range of the original input that one rule masks. */
export interface Span {
  start: number;
  end: number;
  category: string;
  suffix?: string | undefined;
  /** Quote the replacement for a numeric value in serialized JSON. */
  quote?: string | undefined;
}

/** Records a span; empty ranges are dropped. */
export type AddSpan = (start: number, end: number, category: string, suffix?: string) => void;

export interface SpanPass {
  text: string;
  add: AddSpan;
}

interface MergedSpan extends Span {
  rank: number;
  categoryLength: number;
}

/** Orders spans and merges overlapping or adjacent ones; masking whole merged runs means no rule's
 * leftover can expose part of another rule's value.
 * Category rule: the longest constituent span names the merged span; on a tie the earlier rule in
 * {@link collectSpans} wins, so an exact rule labels a known secret it matches exactly
 * (`t=<known-token>` stays `exact_secret`) and the exact-secret category marks what only it covers.
 * @complexity O(k) time and space for k spans (string offsets fit in unsigned 32 bits). */
export function mergeSpans(spans: readonly Span[], { keepAdjacent = false } = {}): Span[] {
  const merged: MergedSpan[] = [];
  // Most text has none; the sort below allocates even for an empty list.
  if (spans.length === 0) return merged;
  for (const rank of orderedSpanRanks({ spans })) {
    const span = spans[rank]!;
    const last = merged.at(-1);
    if (!last || startsSeparateSpan({ start: span.start, end: last.end, keepAdjacent })) {
      merged.push({ start: span.start, end: span.end, category: span.category, suffix: span.suffix, quote: span.quote, rank, categoryLength: span.end - span.start });
      continue;
    }
    absorbSpan(last, span, rank);
  }
  return merged;
}

/** Folds an overlapping span into the run before it. The longer of the two names the run, or on a tie
 * the earlier rule. Positional arguments: an object per span would add to the churn the sort avoids. */
function absorbSpan(run: MergedSpan, span: Span, rank: number): void {
  const length = span.end - span.start;
  // Quoting is valid only when the merged range still covers exactly the JSON value.
  if (span.end > run.end) run.quote = undefined;
  if (span.start === run.start && span.end === run.end) run.quote ??= span.quote;
  if (span.end >= run.end) run.suffix = span.suffix;
  run.end = Math.max(run.end, span.end);
  if (length > run.categoryLength || (length === run.categoryLength && rank < run.rank)) {
    Object.assign(run, { category: span.category, rank, categoryLength: length });
  }
}

export function maskedSpanText({ category, suffix = '', quote = '' }: Span): string {
  return `${quote}[REDACTED:${category}]${quote}${suffix}`;
}

/** Literal-only replacements preserve adjacent occurrences as distinct markers and counts. */
export function startsSeparateSpan({ start, end, keepAdjacent }: { start: number; end: number; keepAdjacent: boolean }, _options = {}): boolean {
  return keepAdjacent ? start >= end : start > end;
}

/** Stable byte-wise radix order of span starts; ranks retain the original rule precedence.
 * Dense labels produce millions of spans: sorting cloned objects both cost k log k and amplified
 * GC. Four counting passes over integer ranks avoid those clones and bound work to O(k), with
 * O(k) scratch space. JavaScript string offsets fit in 32 bits. No caller-owned data is mutated. */
function orderedSpanRanks({ spans }: { spans: readonly Span[] }): Uint32Array {
  let ranks = Uint32Array.from(spans, (_span, rank) => rank);
  let scratch = new Uint32Array(ranks.length);
  const offsets = new Uint32Array(256);
  for (let shift = 0; shift < 32; shift += 8) {
    offsets.fill(0);
    for (const rank of ranks) {
      const bucket = (spans[rank]!.start >>> shift) & 255;
      offsets[bucket] = (offsets[bucket] ?? 0) + 1;
    }
    let total = 0;
    for (let bucket = 0; bucket < offsets.length; bucket++) {
      const count = offsets[bucket] ?? 0;
      offsets[bucket] = total;
      total += count;
    }
    for (const rank of ranks) {
      const bucket = (spans[rank]!.start >>> shift) & 255;
      const position = offsets[bucket] ?? 0;
      scratch[position] = rank;
      offsets[bucket] = position + 1;
    }
    [ranks, scratch] = [scratch, ranks];
  }
  return ranks;
}

/** Adds one span per match of `regex`; `spanOf` maps a match to its value range, or skips it. */
export function collectMatches(
  { pass: { text, add }, regex, spanOf }: {
    pass: SpanPass;
    regex: RegExp;
    spanOf: (match: RegExpMatchArray, index: number) => Span | undefined;
  },
  _optional: Record<string, never> = {},
): void {
  const scan = scannerFor(regex);
  // Most text matches no rule; one test costs far less than setting up a walk over the matches.
  scan.lastIndex = 0;
  if (!scan.test(text)) return;
  scan.lastIndex = 0;
  // `matchAll` walks its own copy, so the shared scanner keeps no position.
  for (const match of text.matchAll(scan)) {
    const span = spanOf(match, match.index ?? 0);
    if (span) add(span.start, span.end, span.category);
  }
}

const scanners = new WeakMap<RegExp, RegExp>();

/** A private global copy of `regex`, made once: a caller-owned or shared regex never carries
 * lastIndex state across requests, and non-global extra patterns match every occurrence too. */
function scannerFor(regex: RegExp): RegExp {
  let scan = scanners.get(regex);
  if (scan === undefined) {
    scan = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
    scanners.set(regex, scan);
  }
  return scan;
}

/** Span of the match's trailing capture `group`, unless that value is already a generated marker
 * (already masked values are not new credentials and should not inflate the audit count). */
export function trailingValue({ category, group }: { category: string; group: number }, _optional = {}) {
  return (match: RegExpMatchArray, index: number): Span | undefined => {
    const value = match[group] ?? '';
    if (isMaskedValue({ value })) return undefined;
    const end = index + match[0].length;
    return { start: end - value.length, end, category };
  };
}
