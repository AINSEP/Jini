import { CATEGORY, EMPTY_QUOTED_ASSIGNMENT_RE, MASK_AWARE_LABELED_SECRET_RE, CHAINED_LABEL_RE, CHAINED_ENDING_RE, URL_SECRET_PARAM_RE, VALUE_OPENERS, isMaskedValue, looksLikeKeySecret } from './redaction-patterns.js';
import { compoundEnding, isCodeValue, isLiteralOrDeclaredCall, isOrdinaryValue, isPlainTokenName, secretFlagValues, secretNamePosition, startsSentence, type SecretNamePosition } from './redaction-label-names.js';
import type { Span, SpanPass } from './redaction-spans.js';
import { isObjectKey, walkContainer, type LabelValue } from './redaction-containers.js';

// After a separator: the brackets of a wrapped value, up to its quote.
const OPENERS_RE = new RegExp(`${VALUE_OPENERS}(?=\\\\*["'])`, 'y');
/** Label values (`password=...`): only the value is masked, so the label stays readable
 * even when no whitespace separates it; a glued credential suffix fails the complete-marker check.
 * A label whose value an earlier rule already masks (see {@link isCoveredField}) is skipped and the
 * scan resumes at the value, so `api-key=x;password=y` and `?password=x&page=2` keep the following
 * field instead of masking it beside the first value. A masked value resumes the scan past its end.
 * A quoted value inside brackets (`={"a b"}`, `=["a", "b"]`) is read as if the quote followed the
 * separator, and so is every further string of its list.
 * The list may contain nested brackets and non-string items.
 * Under a whole secret name (not `key` or a cookie) objects in the value are read too.
 * @complexity O(n + k) for n chars and k earlier spans; each skip resumes past the label and value
 * ends come from forward-only finders, so no run is rescanned. */
export function collectLabeledSecrets({ text, add, hints, earlier, containersOnly = false }: SpanPass & {
  hints: ReadonlySet<number>; earlier: readonly Span[]; containersOnly?: boolean;
}, _options = {}): void {
  if (!containersOnly && text.includes('--')) collectFlagValues({ text, add }, labelValueExtents(text));
  if (!hasSeparator(text)) return;
  const covered = coveredLabelFields({ earlier });
  const extentOf = labelValueExtents(text);
  const trimClosers = closerTrimmer(text);
  const regex = new RegExp(MASK_AWARE_LABELED_SECRET_RE.source, MASK_AWARE_LABELED_SECRET_RE.flags);
  const chained = chainedLabelTest(text);
  const urlField = new RegExp(URL_SECRET_PARAM_RE.source, 'iy');
  const seen = { objectsUpTo: 0 };
  for (let match = regex.exec(text); match; match = regex.exec(text)) {
    if (hints.has(match.index)) continue;
    const position = secretNamePosition({ text, index: match.index, label: match[2], open: match[1], close: match[3] });
    if (!position) {
      regex.lastIndex = match.index + 1;
      continue;
    }
    const start = match.index + match[0].length - 1;
    regex.lastIndex = foreignValueResume({ text, start, name: nameStart(text, match.index, position), urlField, chained })
      ?? maskLabelValue({ match, position, text, start, add, covered, extentOf, trimClosers, seen, containersOnly });
  }
}

function collectFlagValues({ text, add }: SpanPass, extentOf: ReturnType<typeof labelValueExtents>): void {
  let resume = 0;
  for (const { index, start, label } of secretFlagValues(text)) {
    if (index < resume) continue;
    const value = extentOf(start);
    resume = value.end;
    // Generic key options also name ordinary sort and grouping columns.
    const end = value.closingQuote === -1 ? value.end : value.closingQuote;
    const sensitive = label !== 'key' || looksLikeKeySecret(text.slice(start + value.open, end));
    if (sensitive && !isAlreadyMasked(text, start, value)) addLabelValue({ text, add, start, value });
  }
}

/** Masks the value of one label, with every further string of its brackets, and returns where the scan resumes. */
function maskLabelValue(label: LabelContext): number {
  const { position, text, start, add } = label;
  const wrapped = wrappedQuote(text, start);
  const at = wrapped ?? start;
  const value = label.extentOf(at);
  // An empty string in a list holds nothing to mask.
  const skips = (from: number, found: LabelValue): boolean => (wrapped !== undefined && isEmptyString(from, found))
    || skipLabelValue({ ...label, position, start: from, value: found });
  const skipped = skips(at, value);
  const maskFirst = wrapped !== undefined || !label.containersOnly;
  if (!skipped && maskFirst) addLabelValue({ text, add, start: at, value });
  // A bare value's extent can span an entire object even when no part of it was masked.
  const firstMaskEnd = !skipped && maskFirst ? value.end : start;
  const end = maskBracketedStrings(label, { wrapped, skipped, after: value.end, firstMaskEnd, skips });
  return skipped ? at : end;
}

/** Masks the strings that follow the first one of a list, or that sit inside an object, and returns
 * where the last of the list itself ends. */
function maskBracketedStrings({ match, position, text, start, add, seen }: LabelContext, { wrapped, skipped, after, firstMaskEnd, skips }: {
  wrapped: number | undefined; skipped: boolean; after: number; firstMaskEnd: number; skips: (start: number, value: LabelValue) => boolean;
}): number {
  // An unquoted run that opens a list (`[1, "b"]`) is masked, and the list is then read from its start.
  const opensList = !skipped && /^[[({]/.test(text.charAt(start));
  // A walk that read objects already masked every string it passed, so a label inside walks nothing.
  if ((wrapped ?? start) < seen.objectsUpTo || (wrapped === undefined && !opensList)) return after;
  const objects = readsObjects(match[2] ?? '', position);
  const { stop, flatEnd } = walkContainer({
    text, objects,
    onString: (from, found) => {
      if (found.end > firstMaskEnd && !skips(from, found)) addLabelValue({ text, add, start: from, value: found });
    },
  }, wrapped === undefined
    ? { at: start, depth: 0, afterItem: false }
    : { at: after, depth: openBrackets(text.slice(start, wrapped)), afterItem: true });
  if (objects) seen.objectsUpTo = stop;
  return wrapped === undefined ? after : Math.max(after, flatEnd);
}

type LabelContext = Omit<Parameters<typeof skipLabelValue>[0], 'value'> & {
  add: SpanPass['add']; extentOf: ReturnType<typeof labelValueExtents>;
  seen: { objectsUpTo: number };
  containersOnly: boolean;
};

/** `key` alone names too many things, and a cookie's object holds its settings. */
function readsObjects(label: string, position: SecretNamePosition): boolean {
  const name = label.toLowerCase();
  return position === 'whole' && name !== 'key' && !name.includes('cookie');
}

function openBrackets(openers: string): number {
  return openers.match(/[[({]/g)?.length ?? 0;
}

/** The quote of a value that opens with brackets at `start`, unless that string is an object's key. */
function wrappedQuote(text: string, start: number): number | undefined {
  OPENERS_RE.lastIndex = start;
  if (!OPENERS_RE.test(text)) return undefined;
  const quote = OPENERS_RE.lastIndex;
  return isObjectKey(text, quote) ? undefined : quote;
}

function isEmptyString(start: number, { closingQuote, open }: LabelValue): boolean {
  return open > 0 && closingQuote === start + open;
}

/** Every labeled value follows a `:` or `=`, so text with neither needs no label scan. */
function hasSeparator(text: string): boolean {
  return text.includes(':') || text.includes('=');
}

/** Where the scan resumes when another rule owns the value at `start`; undefined when this label does. */
function foreignValueResume({ text, start, name, urlField, chained }: {
  text: string; start: number; name: number; urlField: RegExp; chained: (start: number) => boolean;
}): number | undefined {
  // The URL collector owns complete unquoted parameter values, including quote boundaries.
  // A generic unquoted label would consume the URL's enclosing quote as a secret byte.
  urlField.lastIndex = Math.max(0, name - 1);
  if (urlField.exec(text)) return urlField.lastIndex;
  return chained(start) ? start : undefined;
}

/** True when the value at `start` is itself a label, so the scan should read it as one. */
function chainedLabelTest(text: string): (start: number) => boolean {
  const whole = new RegExp(CHAINED_LABEL_RE.source, CHAINED_LABEL_RE.flags);
  const ending = new RegExp(CHAINED_ENDING_RE.source, CHAINED_ENDING_RE.flags);
  return (start) => {
    whole.lastIndex = start;
    if (whole.test(text)) return true;
    ending.lastIndex = start;
    const prefix = ending.exec(text)?.[1];
    if (prefix === undefined) return false;
    return secretNamePosition({ text, index: start + prefix.length }) === 'ending';
  };
}

/** Where a longer name begins: URL parameter names may hold dots, and the URL rule reads them whole.
 * Each walk stops at the previous assignment's separator, so walks never overlap. */
function nameStart(text: string, index: number, position: SecretNamePosition): number {
  if (position === 'whole') return index;
  let start = index;
  while (start > 0 && /[\w.-]/.test(text.charAt(start - 1))) start--;
  return start;
}

function skipLabelValue({ match, position, text, start, value, covered, trimClosers }: {
  match: RegExpExecArray; position: SecretNamePosition; text: string; start: number; value: LabelValue;
  covered: (start: number, value: LabelValue) => boolean; trimClosers: (end: number) => number;
}): boolean {
  // Resume inside ordinary keys so nested credential labels remain discoverable.
  return covered(start, value) || isAlreadyMasked(text, start, value) || !shouldMaskLabel({ match, position, text, start, value, trimClosers });
}

/** A marker, alone or inside an escaped pair of quotes. */
function isAlreadyMasked(text: string, start: number, { end, open }: LabelValue): boolean {
  if (isMaskedValue({ value: text.slice(start, end) })) return true;
  return open > 1 && isMaskedValue({ value: text.slice(start + open, end - open) });
}

function shouldMaskLabel({ match, position, text, start, value, trimClosers }: {
  match: RegExpExecArray; position: SecretNamePosition; text: string; start: number; value: LabelValue;
  trimClosers: (end: number) => number;
}): boolean {
  const label = match[2] ?? '';
  const generic = label.toLowerCase() === 'key';
  if (value.open === 0 && isLiteralOrDeclaredCall({ text, labelStart: match.index, start })) return false;
  if (position === 'whole' && !generic) return !isSpacedProse({ text, match, start, open: value.open });
  const end = value.closingQuote === -1 ? value.end : value.closingQuote;
  const from = start + value.open;
  const candidate = text.slice(from, Math.max(from, trimClosers(end)));
  if (position === 'ending' && isOrdinaryEnding({ text, match, start, open: value.open, value: candidate })) return false;
  // Generic keys must carry a recognizable credential shape even in inspect/JSON text.
  return !generic || isKeyCredential({ text, match, quoted: value.open > 0, candidate });
}

function isSpacedProse({ text, match, start, open }: {
  text: string; match: RegExpExecArray; start: number; open: number;
}): boolean {
  const label = match[2] ?? '';
  if (open > 0 || match[3] !== '' || !label.includes(' ')) return false;
  return startsSentence({ text, start }) && /^\s*:/.test(text.slice(match.index + label.length, start));
}

function isKeyCredential({ text, match, quoted, candidate }: {
  text: string; match: RegExpExecArray; quoted: boolean; candidate: string;
}): boolean {
  // Schema diagnostics can echo a credential as a rejected field name.
  const diagnostic = /\b(?:Unrecognized|Unknown|Missing|Duplicate) $/.test(text.slice(Math.max(0, match.index - 16), match.index));
  return looksLikeKeySecret(candidate) || (diagnostic && quoted && candidate.length >= 20);
}

/** A longer name followed by source code, or by a value such names hold in ordinary text. */
function isOrdinaryEnding({ text, match, start, open, value }: {
  text: string; match: RegExpExecArray; start: number; open: number; value: string;
}): boolean {
  const name = match[2] ?? '';
  const label = compoundEnding(name) ?? name;
  if (open === 0 && (isCodeValue({ text, start }) || startsSentence({ text, start }))) return true;
  if (label.toLowerCase() === 'token' && isPlainTokenName({ text, labelEnd: match.index + name.length })) return true;
  return isOrdinaryValue({ label, value });
}

/** `trim(end)`: `end` moved back over the `,`, `}` and `]` right before it. Many `key` labels in one
 * unbroken run share a value end, so the last answer is reused; trimming each label's copy of the
 * rest of the run was quadratic on `'key=a,'.repeat(n)`. */
function closerTrimmer(text: string): (end: number) => number {
  let asked = -1;
  let trimmed = -1;
  return (end) => {
    if (end === asked) return trimmed;
    asked = end;
    trimmed = end;
    while (trimmed > 0 && ',}]'.includes(text.charAt(trimmed - 1))) trimmed--;
    return trimmed;
  };
}

/** Preserve quoted diagnostic/JSON values, including the closing quote on truncated echoes. */
function addLabelValue({ text, add, start, value }: SpanPass & { start: number; value: LabelValue }): void {
  const { open, end } = value;
  const closed = value.closingQuote + open === end;
  const suffix = closed ? '' : text.slice(start, start + open);
  add(start + open, end - (closed ? open : 0), CATEGORY.labeledSecret, open > 0 ? suffix : undefined);
}

/** Index earlier spans once so each label's coverage check takes O(1), including dense headers.
 * No I/O; O(k) time/space for k earlier spans. */
function coveredLabelFields({ earlier }: { earlier: readonly Span[] }): (start: number, value: LabelValue) => boolean {
  // Per earlier span start: the furthest end (scalars rather than per-start end lists:
  // dense fields yield millions of spans). A separator proves coverage only at the full value end.
  const furthest = new Map<number, number>();
  for (const { start, end } of earlier) {
    furthest.set(start, Math.max(furthest.get(start) ?? end, end));
  }
  return (start, value) => {
    const at = furthest.has(start) ? start : start + value.open;
    return isCoveredField(furthest.get(at), value);
  };
}

/** True when an earlier span starting at the label value (inside its opening quote, for a quoted
 * value) masks it: `reach` is the furthest such span end.
 * Inside quotes only the closing quote ends the value (`;` and `&` are value text:
 * `password="sk-...;hunter2"` once left `hunter2`); unquoted values also need complete coverage
 * so a provider-prefix rule ending at `;`/`&` cannot leave the rest of a secret visible. */
function isCoveredField(reach: number | undefined, { end, closingQuote, open }: LabelValue): boolean {
  const target = closingQuote + open === end ? closingQuote : end;
  return (reach ?? -1) >= target;
}

/** Extent finder for label values whose starts increase between calls. An unquoted value runs to
 * whitespace or a `;`/`&` followed by a new label (or end of text). Quotes inside an unquoted
 * secret are secret bytes, not terminators. A quoted value runs through its closing quote (a backslash-escaped quote does not
 * close it) and any text glued after it up to whitespace, `;`, `&` or `,` (`"abc def"hunter2` once
 * left `hunter2`), or to the line end when the quote never closes, so spaces, `;` and `&` inside
 * quotes stay in the value. Structured field delimiters after a closing quote stay readable.
 * A value opened by `\"` or `\'` (a quoted value echoed inside another string) ends at the same pair.
 * @complexity Amortized O(1) per call; all calls together scan the text once per finder. */
function labelValueExtents(text: string): (start: number) => LabelValue {
  const runEnd = forwardFinder(text, /\s|[;&](?=$|[\w.-]+\s*[:=])/);
  const gluedEnd = forwardFinder(text, /[\s;&,}\]]/);
  const lineEnd = forwardFinder(text, /[\r\n]/);
  const escapedCloser = indexDeepQuotes(text);
  const opener = /\\+["']/y;
  const closers = new Map([
    ['"', unescapedQuoteFinder(text, /"/)], ["'", unescapedQuoteFinder(text, /'/)],
    ['\\"', forwardFinder(text, /(?<!\\)\\"/)], ["\\'", forwardFinder(text, /(?<!\\)\\'/)],
  ]);
  return (start) => {
    const whitespace = runEnd(start);
    opener.lastIndex = start;
    const quote = opener.exec(text)?.[0] ?? text.charAt(start);
    const closer = quote.length > 2 ? (from: number) => escapedCloser(quote, from) : closers.get(quote);
    if (!closer) return { end: whitespace, closingQuote: -1, open: 0 };
    const open = quote.length;
    const closing = closer(start + open);
    const line = lineEnd(start);
    const limit = open > 2 ? line : text.length;
    if (closing >= limit) return { end: line, closingQuote: -1, open };
    const after = closing + open;
    // An escaped pair is usually followed by the outer string's own quote, which stays.
    const end = open > 1 && /["']/.test(text.charAt(after))
      ? after
      : quotedValueEnd({ text, closing: after - 1, gluedEnd: gluedEnd(after) });
    return { end, closingQuote: closing, open };
  };
}

/** Index deep delimiters once, on demand. Matching at the same escape depth skips quotes inside
 * the value at a different depth. Each delimiter's cursor advances only as far as needed. */
function indexDeepQuotes(text: string): (quote: string, from: number) => number {
  let index: ReturnType<typeof deepQuotePositions> | undefined;
  return (quote, from) => {
    index ??= deepQuotePositions(text);
    const entry = index.get(quote);
    if (!entry) return text.length;
    while (entry.at < entry.positions.length && entry.positions[entry.at]! < from) entry.at++;
    return entry.positions[entry.at] ?? text.length;
  };
}

function deepQuotePositions(text: string): Map<string, { at: number; positions: number[] }> {
  const index = new Map<string, { at: number; positions: number[] }>();
  // Consume complete backslash runs, including those that do not end in a quote.
  for (const match of text.matchAll(/\\{2,}["']?/g)) {
    const quote = match[0];
    if (quote.endsWith('\\')) continue;
    const entry = index.get(quote) ?? { at: 0, positions: [] };
    entry.positions.push(match.index);
    index.set(quote, entry);
  }
  return index;
}

/** `forwardFinder` for a quote that skips backslash-escaped ones: an odd run of backslashes before a
 * quote escapes it (`\\"` is an escaped backslash, then a real quote). Same non-decreasing `from` rule.
 * @complexity O(n) over all calls: each quote's backslash run is counted once. */
function unescapedQuoteFinder(text: string, quote: RegExp): (from: number) => number {
  const next = forwardFinder(text, quote);
  let found = -1;
  return (from) => {
    if (from > found) {
      found = next(from);
      while (found < text.length && isBackslashEscaped(text, found)) found = next(found + 1);
    }
    return found;
  };
}

/** True when an odd run of backslashes ends right before `index`. */
function isBackslashEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  while (text[index - 1 - backslashes] === '\\') backslashes++;
  return backslashes % 2 === 1;
}

/** `find(from)`: the first index at or after `from` matching `pattern`, or `text.length`. `from` must
 * not decrease between calls: one search answers every later `from` up to its result, since nothing
 * matched between the earlier `from` and that result.
 * @complexity O(n) over all calls for n chars. */
function forwardFinder(text: string, pattern: RegExp): (from: number) => number {
  const regex = new RegExp(pattern.source, 'g');
  let found = -1;
  return (from) => {
    if (from > found) {
      regex.lastIndex = from;
      found = regex.exec(text)?.index ?? text.length;
    }
    return found;
  };
}

/** The `[start, end)` of each quoted value: what a global scan with `QUOTED_SECRET_VALUE` matches,
 * in the same order. That scan read to the end of the text from every quote that never closes, which
 * is quadratic on JSON cut short, where every inner quote is `\"`. A later quote of the same kind
 * inside such a failed read is one of its escaped quotes, so a read from it takes the same path and
 * fails at the same place; it is skipped.
 * @complexity O(n): for each quote character, matched values and failed reads never overlap. */
function* quotedValueRanges(text: string): Generator<readonly [start: number, end: number]> {
  // Each body is the inside of QUOTED_SECRET_VALUE. It cannot fail, so it stops either at the
  // closing quote or at the place where the whole value would have failed to match.
  const bodies = { '"': /[^"\\]*(?:\\.[^"\\]*)*/y, "'": /[^'\\]*(?:\\.[^'\\]*)*/y };
  const failedBefore = { '"': 0, "'": 0 };
  const opening = /["']/g;
  for (let match = opening.exec(text); match; match = opening.exec(text)) {
    const quote = match[0] as keyof typeof bodies;
    if (match.index < failedBefore[quote]) continue;
    const body = bodies[quote];
    body.lastIndex = match.index + 1;
    body.test(text);
    const stop = body.lastIndex;
    if (text[stop] !== quote) {
      failedBefore[quote] = stop;
      continue;
    }
    opening.lastIndex = stop + 1;
    yield [match.index, stop + 1];
  }
}

/** Preserve empty credential hints and index their labels once for every later collector.
 * The index reads the original text; spans are emitted at the same precedence as before. O(n). */
export function collectEmptyQuotedAssignments({ text, add }: SpanPass, _options = {}): ReadonlySet<number> {
  const starts = new Set<number>();
  if (!hasSeparator(text)) return starts;
  for (const [start, end] of quotedValueRanges(text)) {
    if (!EMPTY_QUOTED_ASSIGNMENT_RE.test(text.slice(start + 1, end - 1))) continue;
    add(start + 1, end - 1, CATEGORY.labeledSecret);
    // Only credential-label starts inside this quoted hint need skipping; no per-character index.
    const labels = new RegExp(MASK_AWARE_LABELED_SECRET_RE.source, 'gi');
    for (const label of text.slice(start, end).matchAll(labels)) starts.add(start + label.index);
  }
  return starts;
}

/** Standalone diagnostic punctuation stays readable; punctuation glued to credential text is masked. */
function quotedValueEnd({ text, closing, gluedEnd }: { text: string; closing: number; gluedEnd: number }, _options = {}): number {
  return /^[.!)]*$/.test(text.slice(closing + 1, gluedEnd)) ? closing + 1 : gluedEnd;
}
