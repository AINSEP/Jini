import { approvalText } from './contracts/site/approval-i18n.js';
import { redactValue } from './redact.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function copy({ locale, key, count }: { locale: string; key: string; count: number }, _options = {}): string {
  return approvalText({ locale, key: count === 1 ? key.replace(/s$/, '') : key }).replace('{count}', String(count));
}

function nameWords({ name }: { name: string }, _options = {}): string[] {
  return name.replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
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
export function redactApprovalInput({ value, locale, name = '' }: { value: unknown; locale: string; name?: string }, _options = {}): unknown {
  if (name && isHideable(value) && isSecretName({ name })) {
    const length = Array.from(typeof value === 'object' ? JSON.stringify(value) : String(value)).length;
    return copy({ locale, key: 'Hidden value, {count} characters', count: length });
  }
  if (Array.isArray(value)) return value.map((item) => redactApprovalInput({ value: item, locale, name }));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactApprovalInput({ value: item, locale, name: key })]));
}

/** An argument name as words: `replyTo` and `reply_to` both read "Reply to". @complexity O(n) in name length. */
export function approvalFieldLabel({ name }: { name: string }, _options = {}): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  const acronyms = words.replace(/\b(url|css|html|json|api|sql|id)\b/g, word => word.toUpperCase()).trim();
  return acronyms.charAt(0).toUpperCase() + acronyms.slice(1);
}

/** The label of a nested argument. A number is a list position, shown from 1. A key that is not a plain
 * name (a file path, an address) is data the person is approving, so it stays exactly as sent.
 * @complexity O(n) in total key length. */
export function approvalPathLabel({ segments }: { segments: readonly (string | number)[] }, _options = {}): string {
  return segments.map(segment => {
    if (typeof segment === 'number') return String(segment + 1);
    return /^_*[A-Za-z][A-Za-z0-9_-]*$/.test(segment) ? approvalFieldLabel({ name: segment }) : segment;
  }).join(' › ');
}

/** Keep routing and message text open even inside a nested list of recipients.
 * @complexity O(n) in path length. */
export function approvalArgumentKind({ path }: { path: string }, _options = {}): 'header' | 'body' | undefined {
  const words = nameWords({ name: path });
  if (words.some(word => /^(to|cc|bcc|recipients?|addressees?|subject|subjectline|address|addresses|destination|attendees?)$/.test(word))) return 'header';
  if (words.some(word => /^(body|html|message|content|text|plaintext|markdown)$/.test(word))) return 'body';
  if (/^(emails?|title)$/.test(words.at(-1) ?? '')) return 'header';
  return undefined;
}

/** The approval card label for one argument: the schema title, else its path as words.
 * A title that loses what the name says (a recipient or message text) keeps the name beside it,
 * because the card decides from the label what to leave open.
 * @complexity O(k) in path and title length. */
export function approvalArgumentLabel({ segments }: { segments: readonly (string | number)[] }, { title }: { title?: string | undefined } = {}): string {
  const readable = approvalPathLabel({ segments });
  if (!title) return readable;
  const kind = approvalArgumentKind({ path: segments.join('.') });
  return kind && approvalArgumentKind({ path: title }) !== kind ? `${title} (${readable})` : title;
}
