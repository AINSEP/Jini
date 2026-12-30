import { collectStrictCardSpans, isLuhnValid } from './redaction-cards.js';
import { SECRET_SHAPE_PATTERNS } from './secret-shapes.js';
import { PATTERNS, CATEGORY, CARD_CANDIDATE, RECORD_ID_FIELD, UUID_TOKEN, API_KEY_HEADER, API_KEY_QUERY, SHORT_BEARER_RE, NON_BEARER_AUTH_RE, CUSTOM_AUTH_HEADER_RE, COOKIE_HEADER_RE, LONGER_COOKIE_HEADER_RE, PROVIDER_API_KEY_QUERY, URL_CREDENTIALS_RE, HTTP_URL_PATH_RE, URL_PATH_CREDENTIAL_RE, SIGNED_QUERY_RE, URL_SECRET_PARAM_RE, LABELED_URL_PARAM_NAME_RE, OPAQUE_TOKEN_RE, NON_SECRET_TOKEN_RE, EPOCH_TIME_RE, NO_AREA_CODE_RE, ENCODED_URL_CREDENTIALS_RE, CLOSED_STRING_RE, BARE_DELIMITER_RE, COMPLETE_HOST_RE, COMPLETE_AUTHORITY_RE, USER_AND_PORT_RE, PORT_RE, HOST_PREFIX_RE, HOST_WITH_PORT_RE, isMaskedValue, type SecretRedactionPattern, type SecretRedactionOptions } from './redaction-patterns.js';
import { secretNamePosition } from './redaction-label-names.js';
import { collectMatches, trailingValue, type Span, type AddSpan, type SpanPass } from './redaction-spans.js';
import { collectLabeledSecrets, collectEmptyQuotedAssignments } from './redaction-labels.js';
import { collectExactSecrets } from './redaction-exact-secrets.js';
import { collectCookiePairs } from './redaction-containers.js';
import { JSON_ESCAPED_RE, unescapeJsonText } from './redaction-escaped.js';

type CollectOptions = SecretRedactionOptions & {
  wholeTokensOnly?: boolean;
  /** The text is part of one that holds escaped JSON, so read it unescaped even with no hint of its own. */
  escaped?: boolean;
};

// Text escaped more than this many times over is not read back.
const MAX_ESCAPE_DEPTH = 3;

/** Every rule's spans over the original text, in rule-precedence order (see {@link mergeSpans}). */
export function collectSpans({ text }: { text: string }, options: CollectOptions): Span[] {
  const spans = collectEveryView({ text, depth: MAX_ESCAPE_DEPTH, escaped: options.escaped }, options);
  if (options.redactCards === true && options.policy !== 'exact-only' && !options.containersOnly) {
    for (const span of collectStrictCardSpans(text)) spans.push(span);
  }
  return spans;
}

/** The text as written, then, for JSON-escaped text, the same rules over its unescaped reading. */
function collectEveryView(
  { text, depth, escaped }: { text: string; depth: number; escaped?: boolean | undefined }, options: CollectOptions,
): Span[] {
  const spans = collectViewSpans({ text }, options);
  if (depth === 0 || options.policy === 'exact-only' || !(escaped || JSON_ESCAPED_RE.test(text))) return spans;
  const { decoded, originalIndex } = unescapeJsonText({ text });
  for (const { start, end, category, suffix } of collectEveryView({ text: decoded, depth: depth - 1 }, options)) {
    // An empty value has nothing to hide.
    if (end <= start) continue;
    // A restored opening quote is written as the original has it, backslashes included.
    const opening = suffix === undefined ? undefined : text.slice(originalIndex(start - suffix.length), originalIndex(start));
    spans.push({ start: originalIndex(start), end: originalIndex(end), category, suffix: opening });
  }
  return spans;
}

function collectViewSpans({ text }: { text: string }, options: CollectOptions): Span[] {
  const spans: Span[] = [];
  const add: AddSpan = (start, end, category, suffix) => {
    if (end > start || (end === start && suffix !== undefined)) spans.push({ start, end, category, suffix });
  };
  const wholeTokensOnly = options.wholeTokensOnly === true;
  if (options.policy === 'exact-only') {
    collectExactSecrets({ text, add, secrets: options.exactSecrets ?? [] }, { literalOnly: true, wholeTokensOnly });
    return spans;
  }
  collectExactSecrets({ text, add, secrets: options.exactSecrets ?? [] }, { wholeTokensOnly });
  if (options.containersOnly) {
    collectLabeledSecrets({ text, add, hints: new Set(), earlier: spans, containersOnly: true });
    collectCookiePairs({ text, add });
    return spans;
  }
  // Whole PEM blocks use the existing shared vocabulary; every rule sees their original delimiters.
  const hints = collectEmptyQuotedAssignments({ text, add });
  collectUrlCredentials({ text, add });
  collectPatterns({ text, add, patterns: credentialPatterns(options.extraPatterns ?? []) });
  collectKeyedCredentials({ text, add, hints });
  collectLabeledSecrets({ text, add, hints, earlier: spans });
  if (options.policy === 'aggressive') collectOpaqueTokens({ text, add }, new Set(options.diagnosticToolIds));
  collectPiiForPolicy({ text, add }, spans, options);
  return spans;
}

// PII rules are collected last (after credential and opt-in opaque rules) and only when PII
// redaction is on; splitting once keeps each list in PATTERNS order.
const PII_PATTERN_NAMES: readonly string[] = ['email', 'ipv4', 'phone'];
const NON_PII_PATTERNS = PATTERNS.filter((pattern) => !PII_PATTERN_NAMES.includes(pattern.name));
const PII_PATTERNS = PATTERNS.filter((pattern) => PII_PATTERN_NAMES.includes(pattern.name));

/** Built-in credential rules, then the static-scan shapes (labeled `credential`), then the caller's extra rules. */
function credentialPatterns(extraPatterns: readonly SecretRedactionPattern[]): SecretRedactionPattern[] {
  return [
    ...NON_PII_PATTERNS,
    ...SECRET_SHAPE_PATTERNS.map((shape) => ({ name: CATEGORY.credential, regex: shape.pattern })),
    ...extraPatterns,
  ];
}

function collectPatterns({ text, add, patterns }: SpanPass & { patterns: readonly SecretRedactionPattern[] }): void {
  for (const { name, regex } of patterns) {
    collectMatches({ pass: { text, add }, regex, spanOf: (match, index) => ({ start: index, end: index + match[0].length, category: name }) });
  }
}

/** URL userinfo, path credentials and signed query values: credentials recognized by their URL context. */
function collectUrlCredentials(pass: SpanPass): void {
  collectMatches({
    pass, regex: URL_CREDENTIALS_RE,
    spanOf: (match, index) => {
      const matched = match[1] ?? '';
      const userinfo = matched.slice(0, userinfoLength({ matched }));
      if (userinfo === '' || isMaskedValue({ value: userinfo })) return undefined;
      const start = index + match[0].length - '@'.length - matched.length;
      return { start, end: start + userinfo.length, category: CATEGORY.urlCredentials };
    },
  });
  collectRawPasswords(pass);
  collectMatches({
    pass, regex: ENCODED_URL_CREDENTIALS_RE,
    spanOf: (match, index) => {
      const userinfo = match[1] ?? '';
      if (isMaskedValue({ value: userinfo })) return undefined;
      const start = index + '%2F%2F'.length;
      return { start, end: start + userinfo.length, category: CATEGORY.urlCredentials };
    },
  });
  collectUrlPathCredentials(pass);
  collectMatches({ pass, regex: SIGNED_QUERY_RE, spanOf: trailingValue({ category: CATEGORY.signedQuery, group: 2 }) });
}

/** Masks from `//user:` to the last `@` before white space or a closed string, when the user's
 * colon is not followed by a port (see {@link USER_AND_PORT_RE}). The first such start covers any
 * later one. */
function collectRawPasswords({ text, add }: SpanPass): void {
  for (const { run, offset } of urlRuns({ text })) {
    const span = rawPasswordSpan({ run });
    if (span === undefined || isMaskedValue({ value: run.slice(span.start, span.end) })) continue;
    add(offset + span.start, offset + span.end, CATEGORY.urlCredentials);
  }
}

/** From the first `//user:` of a run that is not a plain address to its last `@`. */
function rawPasswordSpan({ run }: { run: string }): { start: number; end: number } | undefined {
  const end = run.lastIndexOf('@');
  for (const match of run.matchAll(USER_AND_PORT_RE)) {
    const start = (match.index ?? 0) + match[1]!.length;
    if (start >= end) return undefined;
    if (!isPlainAddress({ user: match[2]!, rest: match[3]! })) return { start, end };
  }
  return undefined;
}

/** The pieces of `text` that hold an `@` and that one URL cannot run past. */
function* urlRuns({ text }: { text: string }): Generator<{ run: string; offset: number }> {
  if (!text.includes('@')) return;
  for (const piece of text.matchAll(/\S+/g)) {
    if (!piece[0].includes('@')) continue;
    let from = 0;
    for (const closed of piece[0].matchAll(new RegExp(CLOSED_STRING_RE.source, 'g'))) {
      yield { run: piece[0].slice(from, closed.index), offset: (piece.index ?? 0) + from };
      from = closed.index ?? from;
    }
    yield { run: piece[0].slice(from), offset: (piece.index ?? 0) + from };
  }
}

/** `host:port`, a drive (`C:/`), or `user:pw@host` whose path merely holds a later `@`. */
function isPlainAddress({ user, rest }: { user: string; rest: string }): boolean {
  const at = rest.lastIndexOf('@');
  if (at < 0) return PORT_RE.test(rest) || (rest === '' && /^[A-Za-z]$/.test(user));
  const host = HOST_PREFIX_RE.exec(rest.slice(at + 1))![0];
  return COMPLETE_AUTHORITY_RE.test(host) || HOST_WITH_PORT_RE.test(host);
}

/** How much of a `URL_CREDENTIALS_RE` match is userinfo: none when the `@` it reached belongs to
 * later text, all of it when that cannot be told (see {@link CLOSED_STRING_RE}). */
function userinfoLength({ matched }: { matched: string }): number {
  const closed = matched.search(CLOSED_STRING_RE);
  if (closed < 0) return startsWithHost({ matched }) ? 0 : matched.length;
  const url = withoutTrailingEscapes({ text: matched.slice(0, closed) });
  const at = url.lastIndexOf('@');
  if (at >= 0) return at;
  return COMPLETE_AUTHORITY_RE.test(url) ? 0 : matched.length;
}

function startsWithHost({ matched }: { matched: string }): boolean {
  const delimiter = matched.search(BARE_DELIMITER_RE);
  return delimiter >= 0 && COMPLETE_HOST_RE.test(matched.slice(0, delimiter));
}

/** Drops the `\\` that escaped a closing quote. A loop, since an anchored pattern is quadratic here. */
function withoutTrailingEscapes({ text }: { text: string }): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '\\') end -= 1;
  return text.slice(0, end);
}

function collectUrlPathCredentials({ text, add }: SpanPass): void {
  for (const match of text.matchAll(HTTP_URL_PATH_RE)) {
    const rawPath = match[1];
    if (!rawPath) continue;
    const end = match.index + match[0].length;
    const delimiter = text[end];
    const quoted = text[match.index - 1] === "'";
    const path = delimiter === '?' || delimiter === '#' ? rawPath : withoutProseSuffix({ path: rawPath, quoted });
    const offset = end - rawPath.length;
    collectMatches({
      pass: { text: path, add: (start, end, category) => add(offset + start, offset + end, category) },
      regex: URL_PATH_CREDENTIAL_RE,
      spanOf: trailingValue({ category: CATEGORY.urlCredentials, group: 1 }),
    });
  }
}

/** Keep interior punctuation and balanced path parentheses; peel off only a prose suffix. */
function withoutProseSuffix({ path, quoted }: { path: string; quoted: boolean }): string {
  let depth = 0;
  let lastPairedClose = -1;
  for (let index = 0; index < path.length; index++) {
    if (path[index] === '(') {
      depth++;
      continue;
    }
    if (path[index] === ')' && depth > 0) {
      depth--;
      lastPairedClose = index;
    }
  }
  const suffix = quoted ? /[),.;!']/ : /[),.;!]/;
  let end = path.length;
  while (end > lastPairedClose + 1 && suffix.test(path[end - 1]!)) end--;
  return path.slice(0, end);
}

/** Values named by a header, query parameter or bearer prefix. Each rule matches the original
 * text, so overlapping rules (the provider query rule includes a fragment the core rule stops
 * before) merge into one span instead of one leaving a credential suffix beside the other's marker. */
function collectKeyedCredentials(pass: SpanPass & { hints: ReadonlySet<number> }): void {
  collectApiKeyHeaders(pass);
  collectCustomAuthHeaders(pass);
  collectMatches({ pass, regex: PROVIDER_API_KEY_QUERY, spanOf: trailingValue({ category: CATEGORY.apiKeyQuery, group: 2 }) });
  collectMatches({
    pass, regex: API_KEY_QUERY,
    spanOf: (match, index) => {
      const start = index + (match[1] ?? '').length;
      const end = index + match[0].length;
      return isMaskedValue({ value: match[0].slice(start - index) }) ? undefined : { start, end, category: CATEGORY.apiKeyQuery };
    },
  });
  collectMatches({
    pass, regex: SHORT_BEARER_RE,
    spanOf: (match, index) => {
      const start = index + match[0].length;
      const value = withoutQuoteEscape({ text: pass.text, value: match[1] ?? '', start });
      return { start, end: start + value.length, category: CATEGORY.bearerToken };
    },
  });
  collectMatches({ pass, regex: NON_BEARER_AUTH_RE, spanOf: trailingValue({ category: CATEGORY.labeledSecret, group: 1 }) });
  collectCookieHeaders(pass);
  collectCookiePairs(pass);
  collectUrlSecretParams(pass);
}

/** In `Bearer \"x\"` the backslashes before each quote escape it and are no part of the value. */
function withoutQuoteEscape({ text, value, start }: { text: string; value: string; start: number }): string {
  if (!/["']/.test(text[start + value.length] ?? '')) return value;
  let kept = value.length;
  while (value[kept - 1] === '\\') kept -= 1;
  return (value.length - kept) % 2 === 1 ? value.slice(0, kept) : value;
}

/** A cookie header's whole line is one value, under the plain name or a longer one. */
function collectCookieHeaders(pass: SpanPass): void {
  const spanOf = trailingValue({ category: CATEGORY.labeledSecret, group: 1 });
  collectMatches({ pass, regex: COOKIE_HEADER_RE, spanOf });
  collectMatches({
    pass, regex: LONGER_COOKIE_HEADER_RE,
    spanOf: (match, index) => secretNamePosition({ text: pass.text, index }) === 'ending' ? spanOf(match, index) : undefined,
  });
}

/** Keep quotes and neighboring fields intact when masking a credential-named custom header. */
function collectCustomAuthHeaders({ text, add, hints }: SpanPass & { hints: ReadonlySet<number> }, _optional = {}): void {
  collectMatches({
    pass: { text, add }, regex: CUSTOM_AUTH_HEADER_RE,
    spanOf: (match, index) => {
      // An empty quoted hint ends at its own quote; the next field is not its value.
      if (hints.has(index)) return undefined;
      const value = match[3] ?? '';
      // Scheme collectors own the complete expression; consuming only its first word either
      // hides a readable scheme or leaves a short credential visible after it.
      if (/^(?:Bearer|Basic|Token|ApiKey|Digest)$/i.test(value)) return undefined;
      if (isMaskedValue({ value })) return undefined;
      const end = index + match[0].length;
      const quoted = /^["']/.test(value) ? 1 : 0;
      return { start: end - value.length + quoted, end: end - quoted, category: CATEGORY.labeledSecret };
    },
  });
}

/** Header values stop at their quotes; an empty quoted hint cannot borrow the next field.
 * @complexity O(n) over input characters, no I/O. */
function collectApiKeyHeaders(pass: SpanPass & { hints: ReadonlySet<number> }): void {
  const { hints } = pass;
  collectMatches({
    pass, regex: API_KEY_HEADER,
    spanOf: (match, index) => {
      const labelStart = index + (match[1] ?? '').length;
      if (hints.has(labelStart)) return undefined;
      const value = match[5] ?? '';
      if (isMaskedValue({ value })) return undefined;
      const end = index + match[0].length;
      // A quoted value keeps its quotes around the marker.
      const quoted = /^["']/.test(value) ? 1 : 0;
      return { start: end - value.length + quoted, end: end - quoted, category: CATEGORY.apiKeyHeader };
    },
  });
}

/** Secret-named URL query/fragment values; values already masked keep their category. */
function collectUrlSecretParams(pass: SpanPass): void {
  collectMatches({
    pass, regex: URL_SECRET_PARAM_RE,
    spanOf: (match, index) => {
      const separator = match[0].indexOf('=') + 1;
      if (isMaskedValue({ value: match[0].slice(separator) })) return undefined;
      const category = LABELED_URL_PARAM_NAME_RE.test(match[1] ?? '') ? CATEGORY.labeledSecret : CATEGORY.urlSecretParam;
      return { start: index + separator, end: index + match[0].length, category };
    },
  });
}

/** Opt-in bare opaque runs; whole trusted dotted IDs and non-secret diagnostic tokens stay readable. */
function collectOpaqueTokens({ text, add }: SpanPass, trustedIds: ReadonlySet<string>): void {
  for (const token of text.matchAll(/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/g)) {
    if (trustedIds.has(token[0])) continue;
    for (const run of token[0].matchAll(OPAQUE_TOKEN_RE)) {
      if (NON_SECRET_TOKEN_RE.test(run[0])) continue;
      const start = (token.index ?? 0) + (run.index ?? 0);
      add(start, start + run[0].length, CATEGORY.opaqueToken);
    }
  }
}

function collectPiiForPolicy(pass: SpanPass, earlier: readonly Span[], { redactPii, redactCards }: SecretRedactionOptions): void {
  if (redactPii === false) return;
  if (redactPii === 'cards-only') {
    collectCardNumberMatches({ pass, keepRecordIds: true });
    return;
  }
  collectPii(pass, earlier, redactCards === undefined);
}

/** Email/IPv4/phone rules, then Luhn-checked card candidates. The email rule retains alphabetic TLDs so versioned paths stay readable. An "email" whose `@` ends URL userinfo
 * (`scheme://user:pw@host`) is skipped: its local part is already the credential span, and
 * merging it would mask the host, which stays readable for debugging. */
function collectPii(pass: SpanPass, earlier: readonly Span[], legacyCards: boolean): void {
  const userinfoEnds = new Set(earlier.filter(({ category }) => category === CATEGORY.urlCredentials).map(({ end }) => end));
  for (const { name, regex } of PII_PATTERNS) {
    collectMatches({
      pass, regex,
      spanOf: (match, index) => isExemptPii({ name, match, index, userinfoEnds }) ? undefined
        : { start: index - (match.groups?.local?.length ?? 0), end: index + match[0].length, category: name },
    });
  }
  if (legacyCards) collectCardNumberMatches({ pass });
}

/** An "email" that is really a URL's userinfo and host, or a "phone" that is a machine number. */
function isExemptPii({ name, match, index, userinfoEnds }: {
  name: string; match: RegExpMatchArray; index: number; userinfoEnds: ReadonlySet<number>;
}): boolean {
  return (name === 'email' && userinfoEnds.has(index)) || (name === 'phone' && isMachineNumber({ match, index }));
}

/** A timestamp rather than a phone or card number. A leading `+` marks the digits as a phone. */
function isEpochTime({ match, index }: { match: RegExpMatchArray; index: number }): boolean {
  return EPOCH_TIME_RE.test(match[0]) && match.input?.[index - 1] !== '+';
}

/** Bare digits that are no phone number: a time, a size or integer limit, or an impossible area code. */
function isMachineNumber({ match, index }: { match: RegExpMatchArray; index: number }): boolean {
  if (match.input?.[index - 1] === '+') return false;
  return isEpochTime({ match, index }) || NO_AREA_CODE_RE.test(match[0]) || isBinarySize({ digits: match[0] });
}

/** Byte sizes and integer limits (2^31 - 1, 2^32, 10 GiB) sit on a 2^20 boundary, which a phone
 * number does about twice in a million. */
function isBinarySize({ digits }: { digits: string }): boolean {
  if (!/^\d{10,13}$/.test(digits)) return false;
  const value = Number(digits);
  return value % 1_048_576 === 0 || (value + 1) % 1_048_576 === 0;
}

/** Digits that stay readable even when they pass Luhn: a time, or a record id when those are kept. */
function isExemptNumber({ match, index, keepRecordIds }: {
  match: RegExpMatchArray; index: number; keepRecordIds: boolean | undefined;
}): boolean {
  return isEpochTime({ match, index }) || (keepRecordIds === true && isJsonRecordId({ match, index }));
}

function collectCardNumberMatches({ pass, keepRecordIds }: { pass: SpanPass; keepRecordIds?: boolean }): void {
  // Block UUID digits from joining a card candidate while preserving offsets and word boundaries.
  const text = pass.text.replace(UUID_TOKEN, uuid => 'x'.repeat(uuid.length));
  // The candidate already guarantees the length and ASCII digit input needed by Luhn.
  collectMatches({
    pass: { ...pass, text }, regex: CARD_CANDIDATE,
    spanOf: (match, index) =>
      !isExemptNumber({ match, index, keepRecordIds }) && isLuhnValid(match[0].replace(/\D/g, ''))
        ? { start: index, end: index + match[0].length, category: CATEGORY.creditCard } : undefined,
  });
}

// Some runtimes serialize records before emitting a receipt. Protect explicitly named numeric
// identifiers there too, even if the digits happen to pass Luhn.
function isJsonRecordId({ match, index }: { match: RegExpMatchArray; index: number }): boolean {
  if (!/^\d+$/.test(match[0])) return false;
  const text = match.input ?? '';
  const before = text.slice(Math.max(0, index - 128), index);
  const after = text.slice(index + match[0].length, index + match[0].length + 128);
  const field = /"([\w.-]+)"\s*:\s*("?)$/.exec(before);
  if (!field || !RECORD_ID_FIELD.test(field[1]!)) return false;
  return (field[2] === '"' ? /^"\s*[,}]/ : /^\s*[,}]/).test(after);
}

/** Card-number spans alone, for a caller that must leave everything else readable. */
export function collectCardSpans({ text }: { text: string }): Span[] {
  const spans: Span[] = [];
  collectCardNumberMatches({ pass: { text, add: (start, end, category) => { spans.push({ start, end, category }); } } });
  return spans;
}

/** Find PII in a numeric leaf without applying credential or caller-supplied rules. */
export function firstPiiCategory(text: string, legacyCards: boolean): string | undefined {
  let category: string | undefined;
  collectPii({ text, add: (_start, _end, name) => { category ??= name; } }, [], legacyCards);
  return category;
}
