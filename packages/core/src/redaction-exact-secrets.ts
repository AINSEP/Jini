import { CATEGORY, GENERATED_MARKER, MASK_AWARE_LABELED_SECRET_RE, URL_SECRET_PARAM_RE } from './redaction-patterns.js';
import { secretFlagValues, secretNamePosition } from './redaction-label-names.js';
import { collectMatches, mergeSpans, startsSeparateSpan, type Span, type AddSpan, type SpanPass } from './redaction-spans.js';

const LONG_SECRET_LENGTH = 12;
// IDs often contain short hexadecimal fragments. JSON keys and values also contain ordinary words.
function matchesSubstrings(secret: string, structured: boolean): boolean {
  const length = Array.from(secret.slice(0, LONG_SECRET_LENGTH * 2)).length;
  return length >= LONG_SECRET_LENGTH || (!structured && length >= 6 && !/^[a-f0-9]+$/i.test(secret));
}
const WORD_CHAR = /[\p{L}\p{N}]/u;

export function hasExactTokenCharacter(text: string): boolean {
  return WORD_CHAR.test(text);
}

export const EXACT_SECRET_MARKER = `[REDACTED:${CATEGORY.exactSecret}]`;

/** Every non-empty caller-supplied value is eligible for exact-secret masking. */
function isUsableNeedle(secret: string): boolean {
  return secret.length > 0;
}

/** A secret with an alphanumeric edge must not be glued to another letter or number. */
function isWholeToken({ text, needle, start }: { text: string; needle: string; start: number }): boolean {
  const end = start + needle.length;
  const before = Array.from(text.slice(Math.max(0, start - 2), start)).pop() ?? '';
  const after = Array.from(text.slice(end, end + 2))[0] ?? '';
  const first = Array.from(needle.slice(0, 2))[0] ?? '';
  const last = Array.from(needle.slice(-2)).pop() ?? '';
  return !(hasExactTokenCharacter(first) && hasExactTokenCharacter(before))
    && !(hasExactTokenCharacter(last) && hasExactTokenCharacter(after));
}

/** Each usable secret plus its JSON-escaped spelling (`ab"cd` echoed inside JSON as `ab\"cd`). */
export function exactNeedles(secrets: ReadonlyArray<string | undefined | null>, literalOnly = false, structured = false): Map<string, boolean> {
  const needles = new Map<string, boolean>();
  for (const secret of secrets) {
    if (typeof secret !== 'string' || !isUsableNeedle(secret)) continue;
    const substring = matchesSubstrings(secret, structured);
    needles.set(secret, substring || needles.get(secret) === true);
    if (!literalOnly) {
      const escaped = JSON.stringify(secret).slice(1, -1);
      needles.set(escaped, substring || needles.get(escaped) === true);
    }
  }
  return needles;
}

// The whole-token rationale below applies to structured data and hexadecimal values.
// Plain text also masks embedded non-hexadecimal secrets from six characters.
// Count the original characters before JSON escaping so serialization cannot change the cutoff.
/** Caller-supplied secrets masked at whole-token occurrences, with overlapping matches included.
 * Needles of twelve or more characters also match as substrings so long real credentials cannot
 * leak merely because they were echoed against adjacent text. Shorter needles require token
 * boundaries so ordinary words are not mangled (for example, "I [REDACTED]ded"). Matching the
 * original text retains every value rule
 * while wholly contained syntax occurrences preserve labels, markers and URL prefixes. Occurrences arrive
 * in start order and each one either extends the current run or starts the next, so the runs are
 * exactly the union of all occurrences.
 * @complexity O(e·n + s) for e needles, n text chars and s needle chars; consecutive overlapping
 * hits of one needle share a span. */
export function collectExactSecrets({ text, add, secrets }: SpanPass & { secrets: ReadonlyArray<string | undefined | null> }, options: { literalOnly?: boolean; wholeTokensOnly?: boolean } = {}): void {
  const needles = exactNeedles(secrets, options.literalOnly, options.wholeTokensOnly);
  if (needles.size === 0) return;
  const protectedSyntax = options.literalOnly ? [] : exactSyntaxRanges({ text });
  for (const [needle, substring] of needles) {
    const insideSyntax = syntaxContainment({ ranges: protectedSyntax });
    let runStart = -1;
    let runEnd = -1;
    forEachOccurrence({ text, needle, visit: (at) => {
      if (insideSyntax(at, at + needle.length)
        || (!substring && !isWholeToken({ text, needle, start: at }))) return;
      if (startsSeparateSpan({ start: at, end: runEnd, keepAdjacent: options.literalOnly === true })) {
        add(runStart, runEnd, CATEGORY.exactSecret);
        runStart = at;
      }
      runEnd = at + needle.length;
    } });
    add(runStart, runEnd, CATEGORY.exactSecret);
  }
}

/** Preserve diagnostic syntax only when an exact occurrence fits wholly inside it.
 * Crossing a label/marker boundary still masks the complete secret, retaining span-union safety.
 * @complexity O(n + k) time/space over n characters and k syntax ranges; no I/O. */
function exactSyntaxRanges({ text }: { text: string }, _options = {}): Span[] {
  const ranges: Span[] = [];
  const add: AddSpan = (start, end) => { ranges.push({ start, end, category: 'syntax' }); };
  const pass = { text, add };
  collectMatches({ pass, regex: new RegExp(`${GENERATED_MARKER}|\\[redacted\\]`, 'gi'), spanOf: (m, at) => ({ start: at, end: at + m[0].length, category: 'syntax' }) });
  collectMatches({ pass, regex: MASK_AWARE_LABELED_SECRET_RE, spanOf: (m, at) => secretNamePosition({ text, index: at, open: m[1], close: m[3] })
    ? { start: at, end: at + m[0].length - 1, category: 'syntax' }
    : undefined });
  collectMatches({ pass, regex: /\bBearer\s+|\bhttps?:\/\/|(?:x-api-key|api-key|x-goog-api-key)\s*[:=]\s*/gi, spanOf: (m, at) => ({ start: at, end: at + m[0].length, category: 'syntax' }) });
  collectMatches({ pass, regex: URL_SECRET_PARAM_RE, spanOf: (m, at) => ({ start: at, end: at + m[0].indexOf('=') + 1, category: 'syntax' }) });
  for (const { index, start } of secretFlagValues(text)) ranges.push({ start: index, end: start, category: 'syntax' });
  return mergeSpans(ranges);
}

/** Increasing occurrence starts let each needle visit every protected range at most once.
 * @complexity O(k + hits) across calls, O(1) retained state; no I/O. */
function syntaxContainment({ ranges }: { ranges: readonly Span[] }, _options = {}): (start: number, end: number) => boolean {
  let cursor = 0;
  return (start, end) => {
    while (cursor < ranges.length && ranges[cursor]!.end <= start) cursor++;
    const range = ranges[cursor];
    return range !== undefined && range.start <= start && range.end >= end;
  };
}

function advanceMatch({ char, needle, border, matched }: {
  char: number; needle: string; border: Int32Array; matched: number;
}, _optional = {}): number {
  while (matched > 0 && char !== needle.charCodeAt(matched)) matched = border[matched - 1] ?? 0;
  return char === needle.charCodeAt(matched) ? matched + 1 : matched;
}

/** Calls `visit` with the start of every occurrence of `needle` in order, overlapping ones included.
 * Knuth-Morris-Pratt: after a hit the scan keeps the needle's longest border instead of retrying one
 * character later (which cost Θ(n·m) on long overlapping needles), so no text character is read
 * twice; while no partial match is pending, native indexOf skips to the next occurrence.
 * @complexity O(n + m) time, O(m) space for n text and m needle chars. */
function forEachOccurrence({ text, needle, visit }: { text: string; needle: string; visit: (start: number) => void }, _options = {}): void {
  const border = borderTable(needle);
  let matched = 0;
  let at = text.indexOf(needle);
  while (at !== -1) {
    matched = advanceMatch({ char: text.charCodeAt(at), needle, border, matched });
    if (matched === needle.length) {
      visit(at + 1 - needle.length);
      matched = border[matched - 1] ?? 0;
    }
    const next = at + 1;
    if (next >= text.length) break;
    at = matched === 0 ? text.indexOf(needle, next) : next;
  }
}

/** KMP failure table: `border[i]` is the length of the longest proper prefix of `needle[0..i]` that
 * is also its suffix. @complexity O(m) time and space. */
function borderTable(needle: string): Int32Array {
  const border = new Int32Array(needle.length);
  let length = 0;
  for (let i = 1; i < needle.length; i += 1) {
    const char = needle.charCodeAt(i);
    while (length > 0 && char !== needle.charCodeAt(length)) length = border[length - 1] ?? 0;
    if (char === needle.charCodeAt(length)) length += 1;
    border[i] = length;
  }
  return border;
}
