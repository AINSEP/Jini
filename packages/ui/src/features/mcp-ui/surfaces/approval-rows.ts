/** Which tool arguments an approval card shows without a click. Nobody should approve text they have not seen. */
import type { SurfaceDetail } from '@jini-ai/core/contracts/cards';
import { approvalText } from '@jini-ai/core/contracts/site/approval-i18n';
import { redactValue } from '@jini-ai/core/redaction';
import { isHtml, surfaceDetailLabel } from './structured-details.js';

const MAX_ROWS = 12;
const MESSAGE_NAMES: ReadonlySet<string> = new Set(['body', 'html', 'message', 'content', 'text']);
const ENTITIES: Readonly<Record<string, string>> = { '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&#39;': "'" };

type Labels = Readonly<Record<string, string>>;
/** One argument: `parts` are the texts a person has to see for it to count as shown. */
type Field = { path: string; value: unknown; parts: readonly string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function copy({ locale, key, count }: { locale: string; key: string; count: number }, _options = {}): string {
  return approvalText({ locale, key: count === 1 ? key.replace(/s$/, '') : key }).replace('{count}', String(count));
}

function nameWords({ name }: { name: string }, _options = {}): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Asks the core redactor about the name and its last words, so `smtpPassword` counts like `password`. */
function isSecretName({ name }: { name: string }, _options = {}): boolean {
  const words = nameWords({ name });
  return [name, words.slice(-1).join('_'), words.slice(-2).join('_')].some((candidate) => {
    const label = candidate.replace(/(secret|cookie|password)s$/i, '$1');
    return Object.values(redactValue({ value: { [label]: 'x' } }) as object)[0] !== 'x';
  });
}

/** Booleans and missing values say nothing about a secret, so they stay readable. */
function isHideable(value: unknown): boolean {
  return value !== null && value !== undefined && value !== '' && typeof value !== 'boolean';
}

/** A copy of the input, safe to display: values under secret-like names become their length.
 * @complexity O(n) in the input size. */
export function hideSecrets({ value, locale, name = '' }: { value: unknown; locale: string; name?: string }, _options = {}): unknown {
  if (name && isHideable(value) && isSecretName({ name })) {
    const length = Array.from(typeof value === 'object' ? JSON.stringify(value) : String(value)).length;
    return copy({ locale, key: 'Hidden value, {count} characters', count: length });
  }
  if (Array.isArray(value)) return value.map((item) => hideSecrets({ value: item, locale, name }));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hideSecrets({ value: item, locale, name: key })]));
}

function shownText({ value }: { value: unknown }, _options = {}): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  return value === null || value === undefined ? '' : String(value);
}

function isLongText({ text }: { text: string }, _options = {}): boolean {
  return text.length > 80 || /[\r\n]/.test(text);
}

function isShortScalar(item: unknown): boolean {
  if (item === null || typeof item === 'number' || typeof item === 'boolean') return true;
  return typeof item === 'string' && !isLongText({ text: item });
}

function isEmpty({ value }: { value: unknown }, _options = {}): boolean {
  if (value === null || value === undefined) return true;
  return typeof value === 'object' && Object.keys(value as object).length === 0;
}

function isShortList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && value.length > 0 && value.every(isShortScalar);
}

function singleField({ value, path }: { value: unknown; path: string }): Field[] {
  if (!path && isEmpty({ value })) return [];
  const text = typeof value === 'object' ? '' : shownText({ value });
  return [{ path, value, parts: text ? [text] : [] }];
}

/** One field per argument, nested ones under dotted paths; a short list stays one comma-joined field.
 * @complexity O(n * depth) in the input size. */
function fields({ value, path = '' }: { value: unknown; path?: string }, _options = {}): Field[] {
  if (isShortList(value)) {
    const parts = value.map((item) => shownText({ value: item }));
    return [{ path, value: parts.join(', '), parts: parts.filter(Boolean) }];
  }
  if (value !== null && typeof value === 'object' && !isEmpty({ value })) {
    return Object.entries(value).flatMap(([key, item]) => fields({ value: item, path: path ? `${path}.${key}` : key }));
  }
  return singleField({ value, path });
}

/** Tags dropped and line breaks kept, for reading only. The result is escaped like any other text. */
function readableText({ html }: { html: string }, _options = {}): string {
  return html
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^<>]*>/gi, '\n')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(?:nbsp|amp|quot|#39);/g, (entity) => ENTITIES[entity]!)
    .split('\n').map((line) => line.trim()).filter(Boolean).join('\n');
}

/** An HTML message gets its words in the open, above the closed source. */
function fieldRows({ field, labels, locale }: { field: Field; labels: Labels; locale: string }, _options = {}): SurfaceDetail[] {
  const { path, value } = field;
  const label = path ? surfaceDetailLabel({ key: path, path, labels }) : approvalText({ locale, key: 'Input' });
  const name = path.split('.').filter((part) => !/^\d+$/.test(part)).pop() ?? '';
  if (typeof value !== 'string' || !isHtml({ value }) || !MESSAGE_NAMES.has(nameWords({ name }).pop() ?? '')) return [{ label, value }];
  const readable = readableText({ html: value });
  return [...(readable ? [{ label, value: readable }] : []), { label, value }];
}

/** A short value counts as shown only as a whole word, so `1` inside `100` does not count. */
function containsWord({ text, word }: { text: string; word: string }, _options = {}): boolean {
  const joined = /[\p{L}\p{N}_@-]/u;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (!joined.test(text.charAt(at - 1)) && !joined.test(text.charAt(at + word.length))) return true;
  }
  return false;
}

function detailTexts(value: unknown): string[] {
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(detailTexts);
  return [shownText({ value })];
}

/** The host's rows, then any long text they left out, then the names of short arguments they left out. */
function afterHostRows(
  { all, details, labels, locale }: { all: readonly Field[]; details: readonly SurfaceDetail[]; labels: Labels; locale: string },
  _options = {},
): SurfaceDetail[] {
  const texts = details.flatMap((detail) => detailTexts(detail.value));
  const isShown = (part: string): boolean => isLongText({ text: part })
    ? texts.some((text) => text.includes(part))
    : texts.some((text) => containsWord({ text, word: part }));
  const missing = all.filter((field) => !field.parts.every(isShown));
  const long = missing.filter((field) => field.parts.some((text) => isLongText({ text })));
  const names = missing.filter((field) => !long.includes(field)).map((field) => field.path || approvalText({ locale, key: 'Input' }));
  return [
    ...details,
    ...long.flatMap((field) => fieldRows({ field, labels, locale })),
    ...(names.length ? [{ label: approvalText({ locale, key: 'Not shown above' }), value: names.join(', ') }] : []),
  ];
}

/** Up to {@link MAX_ROWS} fields in input order; long texts are picked first so a message is not the one dropped. */
function pickFields({ all }: { all: readonly Field[] }, _options = {}): Field[] {
  const rank = (field: Field): number => Number(field.parts.some((text) => isLongText({ text })));
  const picked = new Set([...all].sort((a, b) => rank(b) - rank(a)).slice(0, MAX_ROWS));
  return all.filter((field) => picked.has(field));
}

/** The open rows of an approval card, and how many arguments are only under Details.
 * @complexity O(n * (depth + d)) for n input bytes and d host detail texts. */
export function approvalRows(
  { input, details, labels, locale }: { input: unknown; details: readonly SurfaceDetail[]; labels: Labels; locale: string },
  _options = {},
): { details: readonly SurfaceDetail[]; more?: string } {
  const all = fields({ value: input });
  if (details.length) return { details: afterHostRows({ all, details, labels, locale }) };
  const picked = pickFields({ all });
  const rest = all.length - picked.length;
  return {
    details: picked.flatMap((field) => fieldRows({ field, labels, locale })),
    ...(rest ? { more: copy({ locale, key: '{count} more fields', count: rest }) } : {}),
  };
}
