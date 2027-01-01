import { JSON_ESCAPED_RE, unescapeJsonText } from './redaction-escaped.js';
import { CATEGORY } from './redaction-patterns.js';
import type { Span } from './redaction-spans.js';

export function isLuhnValid(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const CARD_NETWORKS = [
  /^4\d{12}(?:\d{3}){0,2}$/, // Visa
  /^(?:5[1-5]\d{2}|2(?:22[1-9]|2[3-9]\d|[3-6]\d{2}|7(?:[01]\d|20)))\d{12}$/, // Mastercard
  /^3[47]\d{13}$/, // American Express
  /^(?:6011\d{12,15}|65\d{14,17}|64[4-9]\d{13,16})$/, // Discover
  /^(?:30[0-5]\d{11}|3095\d{10}|3[689]\d{12})$/, // Diners Club
  /^35(?:2[89]|[3-8]\d)\d{12,15}$/, // JCB
];

export function isCardNumber(digits: string): boolean {
  return (CARD_NETWORKS.some(network => network.test(digits)) || isDiscoverRange(digits)) && isLuhnValid(digits);
}

function isDiscoverRange(digits: string): boolean {
  if (!/^622\d{13,16}$/.test(digits)) return false;
  const prefix = Number(digits.slice(0, 6));
  return prefix >= 622126 && prefix <= 622925;
}

export function isCardField(key: string): boolean {
  return /^(?:(?:credit|debit)[_-]?)?card(?:[_-]?number)?s?$/i.test(key);
}

export function isIdField(key: string): boolean {
  return /^id$|_id$/i.test(key) || key.endsWith('Id') || key.endsWith('ID');
}

// Take only a whole numeric run. Hyphens and dots can join identifiers, while a period
// at the end of a sentence can follow a card.
const CARD_RUN = String.raw`(?<![\p{L}\p{N}_@+-]|[\p{L}\p{N}_]\.|\d )\d(?:[ -]?\d){12,18}`;
const STANDALONE_CARD = new RegExp(String.raw`${CARD_RUN}(?![\p{L}\p{N}_@+-]|\.[\p{L}\p{N}_]| \d)`, 'gu');

// A card is often followed by one space and its expiry (MM/YY or MM/YYYY) or security code.
// A code followed by further digit groups is an ordinary digit run, unless an expiry comes next.
const EXPIRY = String.raw`(?:0[1-9]|1[0-2])\/(?:20)?\d{2}(?![\p{L}\p{N}_\/])`;
const SECURITY_CODE = String.raw`\d{3,4}(?:(?= ${EXPIRY})|(?![\p{L}\p{N}_@+\/-]|\.[\p{L}\p{N}_]| \d))`;
// Both the longest and the shortest reading are tried: a 19-digit card before an expiry needs the
// longest, and a 16-digit card before a code and an expiry needs the shortest.
const CARDS_BEFORE_DETAIL = ['', '?'].map(
  lazy => new RegExp(String.raw`${CARD_RUN}${lazy}(?= (?:${EXPIRY}|${SECURITY_CODE}))`, 'gu'),
);

function appendTextSpans(spans: Span[], text: string, offset: number): void {
  // Readings of one card share its start, so the first that passes wins, the whole run before the rest.
  const ends = new Map<number, number>();
  for (const pattern of [STANDALONE_CARD, ...CARDS_BEFORE_DETAIL]) {
    for (const match of text.matchAll(pattern)) {
      if (!ends.has(match.index) && isCardNumber(match[0].replace(/[ -]/g, ''))) ends.set(match.index, match.index + match[0].length);
    }
  }
  for (const [start, end] of [...ends].sort(([a], [b]) => a - b)) {
    spans.push({ start: offset + start, end: offset + end, category: CATEGORY.creditCard });
  }
}

// Keep offsets and the original spelling when a tool provides serialized JSON rather
// than an object. In particular, do not round unrelated numeric values by reserializing.
const JSON_STRING_TOKEN = /"((?:[^"\\]|\\[\s\S])*)"(\s*:)?/;
const JSON_NUMBER_TOKEN = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/;
const JSON_PUNCTUATION_TOKEN = /[[\]{}]/;
const JSON_CARD_TOKEN = new RegExp(
  [JSON_STRING_TOKEN.source, JSON_NUMBER_TOKEN.source, JSON_PUNCTUATION_TOKEN.source].join('|'), 'g');

// The token pattern above overflows the regex stack on strings of about 12 million characters,
// so longer text gets the plain text scan.
const MAX_JSON_TEXT = 4_000_000;

function isJsonContainer(text: string): boolean {
  if (!/^\s*[[{]/.test(text)) return false;
  try { JSON.parse(text); return true; } catch { return false; }
}

function appendJsonStringSpans(spans: Span[], value: string, offset: number): void {
  const { decoded, originalIndex } = unescapeJsonText({ text: value });
  const matches: Span[] = [];
  appendTextSpans(matches, decoded, 0);
  for (const span of matches) {
    spans.push({ ...span, start: offset + originalIndex(span.start), end: offset + originalIndex(span.end) });
  }
}

// Some runtimes serialize records before emitting a receipt. Protect explicitly named numeric
// identifiers there too, even if the digits happen to pass Luhn.
function jsonValueSpans(spans: Span[], token: RegExpMatchArray, key: string): void {
  const [value, quoted] = token;
  if (quoted !== undefined) {
    if (!isIdField(key)) appendJsonStringSpans(spans, quoted, token.index! + 1);
    return;
  }
  if (isCardField(key) && isCardNumber(value!)) {
    // The marker must be quoted to keep the result valid JSON.
    spans.push({ start: token.index!, end: token.index! + value!.length, category: CATEGORY.creditCard, quote: '"' });
  }
}

function collectJsonCardSpans(text: string): Span[] {
  const spans: Span[] = [];
  const parents: string[] = [];
  let key: string | undefined;
  for (const token of text.matchAll(JSON_CARD_TOKEN)) {
    const [value, quoted, colon] = token;
    if (colon !== undefined) {
      key = unescapeJsonText({ text: quoted! }).decoded;
      continue;
    }
    const field = key ?? parents.at(-1) ?? '';
    switch (value) {
      case '{': parents.push(''); break;
      case '[': parents.push(field); break;
      case '}':
      case ']': parents.pop(); break;
      default: jsonValueSpans(spans, token, field);
    }
    key = undefined;
  }
  return spans;
}

/** Spans for text that is JSON, plain or escaped; undefined for any other text. */
function jsonTextSpans(text: string): Span[] | undefined {
  if (isJsonContainer(text)) return collectJsonCardSpans(text);
  if (!JSON_ESCAPED_RE.test(text)) return undefined;
  const { decoded, originalIndex } = unescapeJsonText({ text });
  if (!isJsonContainer(decoded)) return undefined;
  return collectJsonCardSpans(decoded).map(span => ({
    ...span, start: originalIndex(span.start), end: originalIndex(span.end), quote: span.quote ? '\\"' : undefined,
  }));
}

export function collectStrictCardSpans(text: string): Span[] {
  const json = text.length <= MAX_JSON_TEXT ? jsonTextSpans(text) : undefined;
  if (json) return json;
  const spans: Span[] = [];
  appendTextSpans(spans, text, 0);
  return spans;
}
