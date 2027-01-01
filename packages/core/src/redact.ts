/**
 * @module redact
 *
 * Lexical secret / PII scrubber for telemetry payloads. Originally a verbatim port of
 * OD's daemon redactor — no product-identity strings or hardcoded env vars in the original,
 * so no genericization was needed. The shared kernel now also covers the CLI/provider rule
 * union and accepts explicit host secrets; the original categories and rationale stay here.
 *
 * Runs before any prompt or assistant text is sent to an external
 * observability sink. The default policy is intentionally conservative:
 * each one matches a well-defined token shape with extremely low
 * false-positive rate (API keys have a fixed prefix, JWTs have the
 * "header.payload.signature" triple, credit-card matches go through a Luhn
 * check). What this file does NOT do — and any caller-facing copy must
 * reflect that — is detect names, addresses, business secrets, or anything
 * that requires understanding the meaning of the surrounding text. That's
 * an ML / LLM problem this module doesn't take on. Callers can explicitly opt
 * into `policy: 'aggressive'` to also mask bare 20+ character opaque runs;
 * that CLI-style heuristic trades identifier/path readability for broader masking
 * and must never be used by diagnostics or secret-scan guards.
 *
 * Output format: every match is replaced by `[REDACTED:<kind>]` so a
 * reviewer reading a trace can see exactly which category fired without
 * recovering the original value.
 *
 * References:
 * - Langfuse client-side masking guidance:
 *   https://langfuse.com/docs/observability/features/masking
 * - GitHub token format:
 *   https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github
 * - AWS access key shape: 'AKIA' + 16 uppercase alphanumerics.
 * - Luhn algorithm (credit cards): https://en.wikipedia.org/wiki/Luhn_algorithm
 */

import type { JsonValue } from './primitives/json.js';
import { CATEGORY, cardPolicy, RECORD_ID_FIELD, looksLikeKeySecret, type SecretRedactionOptions } from './redaction-patterns.js';
import { isOrdinaryValue, isPlainTokenName, secretFieldLabel } from './redaction-label-names.js';
import { collectCardSpans, collectSpans, firstPiiCategory } from './redaction-collectors.js';
import { collectStrictCardSpans, isCardField, isCardNumber, isIdField } from './redaction-cards.js';
import { maskedSpanText, mergeSpans } from './redaction-spans.js';
import { EXACT_SECRET_MARKER } from './redaction-exact-secrets.js';

/**
 * Returns `input` with every recognised secret / PII pattern replaced by a
 * `[REDACTED:<kind>]` marker. Under the default policies, idempotent — re-running on already redacted
 * text only matches new tokens. Exact occurrences wholly within credential labels or generated markers preserve that syntax;
 * crossing occurrences still mask their complete range; all value rules still see the original context. Defaults to conservative; `{ policy: 'aggressive' }`
 * additionally masks bare 20+ character opaque runs. Exact secrets and extra patterns
 * are honored under either heuristic policy.
 * Exact-only replaces only supplied secrets in one pass,
 * preserves unmatched characters, and inserts the optional literal marker without reprocessing it.
 *
 * Empty / non-string input passes through unchanged so the caller can use
 * this as a no-op on optional fields.
 */
export function redactSecrets({ input }: { input: string }, options: SecretRedactionOptions = {}): string {
  return redactSecretsWithCounts({ input }, options).redacted;
}

/** Masks only Luhn-valid card numbers, leaving every other secret and PII shape as written. */
export function redactCardNumbers({ input }: { input: string }): string {
  return redactCreditCardsWithCounts({ input }).redacted;
}

/** Count card-only replacements using the same matching rules as the uncounted form. */
export function redactCreditCardsWithCounts({ input }: { input: string }, _options = {}): {
  redacted: string; counts: Record<string, number>;
} {
  const spans = collectCardSpans({ text: input });
  let redacted = '';
  let cursor = 0;
  for (const { start, end, category } of spans) {
    redacted += `${input.slice(cursor, start)}[REDACTED:${category}]`;
    cursor = end;
  }
  return {
    redacted: redacted + input.slice(cursor),
    counts: spans.length === 0 ? {} : { credit_card: spans.length },
  };
}

/** The strict form for recorded results: masks only standalone numbers that pass both the card network
 * and Luhn checks, so ids and other long digit runs stay readable. */
export function redactStandaloneCardNumbers({ input }: { input: string }): string {
  let redacted = '';
  let cursor = 0;
  for (const span of collectStrictCardSpans(input)) {
    redacted += input.slice(cursor, span.start) + maskedSpanText(span);
    cursor = span.end;
  }
  return redacted + input.slice(cursor);
}

/** Scrub keys and strings in the value's JSON form, including the output of toJSON. */
export function redactValue({ value }: { value: unknown }, options: SecretRedactionOptions = {}): JsonValue {
  try {
    // Preserve words and identifiers containing short tokens while still masking embedded long credentials.
    const structured = { ...cardPolicy(options), wholeTokensOnly: true };
    return redactJsonValue(parsedForRedaction(value), structured, false);
  } catch {
    // Result hooks can throw with sensitive details. Never return the raw value or error.
    return '[Unserializable]';
  }
}

/** `value` as the data its JSON form holds. Throws when it has none. */
export function parsedForRedaction(value: unknown): JsonValue {
  return JSON.parse(jsonForRedaction(value) ?? 'null') as JsonValue;
}

function jsonForRedaction(value: unknown): string | undefined {
  const ancestors: object[] = [];
  const active = new Set<object>();
  // JSON calls toJSON first and supplies the holder as `this`. Track only that branch so
  // a shared reference in two fields is redacted twice, not mistaken for a cycle.
  return JSON.stringify(value, function (this: object, _key, entry: unknown) {
    if (typeof entry === 'bigint') return entry.toString();
    if (entry === null || typeof entry !== 'object') return entry;
    while (ancestors.length && ancestors.at(-1) !== this) active.delete(ancestors.pop()!);
    if (active.has(entry)) return '[Circular]';
    active.add(entry);
    ancestors.push(entry);
    return entry;
  });
}

const LABELED_MASK = `[REDACTED:${CATEGORY.labeledSecret}]`;
const AUTHORIZATION_SETTINGS: ReadonlySet<string> = new Set(['permission']);
const COOKIE_SETTINGS: ReadonlySet<string> = new Set(['name', 'maxAge', 'sameSite', 'path', 'domain', 'secure', 'httpOnly', 'expires']);

// A timestamp or counter can have the same digits as a phone or a Luhn-valid card.
// By default, only a field naming that kind of PII gives a JSON number the necessary context.
function redactNumber(value: number, key: string, options: SecretRedactionOptions): JsonValue {
  if (options.policy === 'exact-only') return value;
  if (options.redactCards === true && isCardField(key) && isCardNumber(String(value))) return `[REDACTED:${CATEGORY.creditCard}]`;
  if (options.redactPii === false) return value;
  if (options.redactPii === 'cards-only') return isCardField(key) ? redactNumericCard(value) : value;
  return redactPiiNumber(value, key, options);
}

function redactPiiNumber(value: number, key: string, options: SecretRedactionOptions): JsonValue {
  if (/^(?:(?:mobile|home|work|cell)[_-]?)?(?:phone|tel|telephone|mobile)(?:[_-]?number)?s?$/i.test(key)) return '[REDACTED:phone]';
  if (options.redactCards === undefined && isCardField(key)) return `[REDACTED:${CATEGORY.creditCard}]`;
  if (/^(?:ssn|social[_-]?security(?:[_-]?number)?)s?$/i.test(key)) return `[REDACTED:${CATEGORY.ssn}]`;
  // A numeric leaf has no surrounding prose to preserve, so mask the entire value on a match.
  const category = options.redactUnlabeledNumbers ? firstPiiCategory(String(value), options.redactCards === undefined) : undefined;
  if (category !== undefined) return `[REDACTED:${category}]`;
  return value;
}

function redactNumericCard(value: number): JsonValue {
  const text = String(value);
  const redacted = redactCardNumbers({ input: text });
  return redacted === text ? value : redacted;
}

/** Options for walking a value; `masked` holds texts already masked under these same options. */
type WalkOptions = SecretRedactionOptions & {
  masked?: ReadonlyMap<string, string>;
  maskedIds?: ReadonlyMap<string, string>;
};

function maskText(input: string, options: WalkOptions): string {
  return options.masked?.get(input) ?? redactSecrets({ input }, options);
}

function maskString(input: string, key: string, options: WalkOptions): string {
  if (options.redactCards !== true || !isIdField(key)) return maskText(input, options);
  // Identifier fields still get credential and exact-secret rules.
  return options.maskedIds?.get(input) ?? redactSecrets({ input }, { ...options, redactCards: false });
}

/** Masks parsed data; `labeled` is true under a field whose name marks its whole value secret. */
export function redactJsonValue(input: JsonValue, options: WalkOptions, labeled: boolean, key = ''): JsonValue {
  if (typeof input === 'string') return redactJsonString(input, options, labeled, key);
  if (typeof input === 'number') return labeled ? LABELED_MASK : redactNumber(input, key, options);
  if (Array.isArray(input)) return input.map(value => redactJsonValue(value, options, labeled, key));
  if (input === null || typeof input !== 'object') return input;
  return redactJsonObject(input, options, labeled);
}

function redactJsonString(input: string, options: WalkOptions, labeled: boolean, key: string): string {
  if (labeled && input !== '') return LABELED_MASK;
  // JSON transports use decimal strings for identifiers outside the safe integer range.
  // Keep credential redaction active even when a field's digits are an identifier.
  if (options.redactPii === 'cards-only' && RECORD_ID_FIELD.test(key) && /^\d{13,19}$/.test(input)) {
    return redactSecrets({ input }, { ...options, redactPii: false });
  }
  return maskString(input, key, options);
}

function redactJsonObject(input: Record<string, JsonValue>, options: WalkOptions, labeled: boolean): JsonValue {
  const entries = new Map<string, JsonValue>();
  const suffixes = new Map<string, number>();
  for (const [key, value] of Object.entries(input)) {
    const masked = maskText(key, options);
    const outputKey = masked === key ? key : uniqueMaskedKey(masked, input, entries, suffixes);
    entries.set(outputKey, redactJsonValue(value, options, labeled || isLabeledValue(key, value, options), key));
  }
  return Object.fromEntries(entries);
}

function isLabeledValue(key: string, value: JsonValue, options: SecretRedactionOptions): boolean {
  if (options.policy === 'exact-only') return false;
  // Ordinary data keys use value shapes to distinguish credentials from identifiers.
  if (key.toLowerCase() === 'key') return typeof value === 'string' && looksLikeKeySecret(value);
  const found = secretFieldLabel({ key });
  if (!found) return false;
  if (found.position === 'ending' && isOrdinaryField(key, found.label, value)) return false;
  return !isCredentialSettings(found.label, value);
}

/** A longer name (`sort_key`, `next_token`) whose value is not what a credential field holds. */
function isOrdinaryField(key: string, label: string, value: JsonValue): boolean {
  const word = label.toLowerCase();
  if (word === 'key') return !(typeof value === 'string' && looksLikeKeySecret(value));
  if (word === 'token' && isPlainTokenName({ text: key, labelEnd: key.length })) return true;
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  return isOrdinaryValue({ label, value: String(value) });
}

function isCredentialSettings(key: string, value: JsonValue): boolean {
  // Authorization descriptors and cookie consent settings use these same labels for records.
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const label = key.toLowerCase();
  const allowed = label === 'authorization' ? AUTHORIZATION_SETTINGS : label === 'cookie' ? COOKIE_SETTINGS : undefined;
  return allowed !== undefined && Object.entries(value).every(([name, setting]) =>
    allowed.has(name) && (setting === null || typeof setting !== 'object'));
}

function uniqueMaskedKey(key: string, input: Record<string, JsonValue>, entries: ReadonlyMap<string, JsonValue>, suffixes: Map<string, number>): string {
  if (!Object.hasOwn(input, key) && !entries.has(key)) return key;
  let suffix = suffixes.get(key) ?? 2;
  while (Object.hasOwn(input, `${key}#${suffix}`) || entries.has(`${key}#${suffix}`)) suffix++;
  suffixes.set(key, suffix + 1);
  return `${key}#${suffix}`;
}

/**
 * Same as {@link redactSecrets} but also returns per-category counts so the
 * caller can attach an audit summary to the trace metadata ('we stripped 2
 * keys + 1 email before send').
 *
 * Every rule matches the ORIGINAL input and contributes value spans; overlapping or adjacent
 * spans merge, and one left-to-right pass writes one marker per merged span. Sequential
 * substitution passes leaked in every order tried: each pass saw text an earlier pass had
 * changed. Exact secrets run first split labels (`a` inside `password=hunter2` left `hunter2`) and
 * lost context (`note password=` left `hunter2`); run last, a lexical rule that stopped partway
 * (the label rule at whitespace, vendor/query rules at `.`, `;`, `&`, `!` or quotes) left the rest
 * of a known secret visible; protecting spans exempted secrets overlapping a marker; and
 * overlapping secrets left a tail behind. Opt-in aggressive opaque
 * rules are collected before PII rules so a numeric token keeps the opaque category when tied.
 * @complexity O(n·(r + e) + s + k) for n input chars, r rules, e exact-secret needles, s needle
 * chars and k spans.
 */
export function redactSecretsWithCounts({ input }: { input: string }, options: SecretRedactionOptions = {}): {
  redacted: string;
  counts: Record<string, number>;
} {
  const counts: Record<string, number> = {};
  if (!input) return { redacted: input, counts };
  const spans = mergeSpans(collectSpans({ text: input }, cardPolicy(options)), { keepAdjacent: options.policy === 'exact-only' });
  let redacted = '';
  let cursor = 0;
  for (const span of spans) {
    counts[span.category] = (counts[span.category] ?? 0) + 1;
    const marker = options.policy === 'exact-only' ? options.marker ?? EXACT_SECRET_MARKER : maskedSpanText(span);
    redacted += input.slice(cursor, span.start) + marker;
    cursor = span.end;
  }
  return { redacted: redacted + input.slice(cursor), counts };
}
