/** Which tool arguments an approval card shows without a click. Nobody should approve text they have not seen. */
import type { SurfaceDetail } from '@jini-ai/core/contracts/cards';
import { approvalText } from '@jini-ai/core/contracts/site/approval-i18n';
import { approvalArgumentKind, approvalPathLabel } from '@jini-ai/core';
import { codeKind, isHtml } from './structured-details.js';

const MAX_ROWS = 12;
const ENTITIES: Readonly<Record<string, string>> = { '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&#39;': "'" };

type Labels = Readonly<Record<string, string>>;
/** One argument: `parts` are the texts a person has to see for it to count as shown. */
type Field = { path: string; segments: readonly (string | number)[]; value: unknown; parts: readonly string[] };

function copy({ locale, key, count }: { locale: string; key: string; count: number }, _options = {}): string {
  return approvalText({ locale, key: count === 1 ? key.replace(/s$/, '') : key }).replace('{count}', String(count));
}

function shownText({ value }: { value: unknown }, _options = {}): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  return value === null || value === undefined ? '' : String(value);
}

function isLongText({ text }: { text: string }, _options = {}): boolean {
  return text.length > 80 || /[\r\n]/.test(text);
}

function isLongCode(path: string, value: unknown, format?: SurfaceDetail['format']): boolean {
  if (typeof value !== 'string' || !isLongText({ text: value })) return false;
  // A message or recipient stays readable even if its text happens to resemble code.
  if (approvalArgumentKind({ path })) return false;
  const words = path.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return codeKind({ value, path, ...(format === undefined ? {} : { format }) }) !== undefined
    || /\b(?:scripts?|code|command|sql|stylesheet)\b/.test(words.replaceAll('_', ' '));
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

function singleField({ value, segments }: { value: unknown; segments: Field['segments'] }): Field[] {
  const path = segments.join('.');
  if (!path && isEmpty({ value })) return [];
  const text = typeof value === 'object' ? '' : shownText({ value });
  return [{ path, segments, value, parts: text ? [text] : [] }];
}

/** One field per argument, nested ones under dotted paths; a short list stays one comma-joined field.
 * @complexity O(n * depth) in the input size. */
function fields({ value, segments = [] }: { value: unknown; segments?: Field['segments'] }, _options = {}): Field[] {
  if (isShortList(value)) {
    const parts = value.map((item) => shownText({ value: item }));
    return [{ path: segments.join('.'), segments, value: parts.join(', '), parts: parts.filter(Boolean) }];
  }
  if (value !== null && typeof value === 'object' && !isEmpty({ value })) {
    return Object.entries(value).flatMap(([key, item]) =>
      fields({ value: item, segments: [...segments, Array.isArray(value) ? Number(key) : key] }));
  }
  return singleField({ value, segments });
}

/** A schema title when the tool declares one, else the argument names as words. */
function fieldLabel({ path, segments }: Field, labels: Labels): string {
  return Object.hasOwn(labels, path) ? labels[path]! : approvalPathLabel({ segments });
}

/** Tags dropped and line breaks kept, for reading only. The result is escaped like any other text. */
function readableText({ html }: { html: string }, _options = {}): string {
  return html
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^<>]*>/gi, '\n')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(?:nbsp|amp|quot|#39);/g, (entity) => ENTITIES[entity]!)
    .split('\n').map((line) => line.trim()).filter(Boolean).join('\n');
}

function isHtmlBody(path: string, value: unknown): value is string {
  // An explicitly named email body or HTML argument is meant to be read as
  // prose. Generic message fields can contain markup the recipient needs verbatim.
  const words = path.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/);
  return words.some(word => word === 'body' || word === 'html') && typeof value === 'string' && isHtml({ value });
}

/** An HTML message gets its words in the open, above the closed source. */
function bodyRows(row: SurfaceDetail, path: string): SurfaceDetail[] {
  if (!isHtmlBody(path, row.value)) return [row];
  const readable = readableText({ html: row.value });
  return readable ? [{ label: row.label, value: readable }, row] : [row];
}

function fieldRows({ field, labels, locale }: { field: Field; labels: Labels; locale: string }, _options = {}): SurfaceDetail[] {
  const { path, value } = field;
  const label = path ? fieldLabel(field, labels) : approvalText({ locale, key: 'Input' });
  return bodyRows({ label, value }, path);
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

/** The host's rows, then any long text they left out, then the names of short arguments they left out.
 * A host that says its rows are complete gets no names; long text is still shown.
 * Only fields eligible for the open rows reach this step. Recipients and message text are included at any length. */
function afterHostRows(
  { all, details, labels, locale }: { all: readonly Field[]; details: readonly SurfaceDetail[]; labels: Labels; locale: string },
  { detailsAreComplete = false }: { detailsAreComplete?: boolean } = {},
): SurfaceDetail[] {
  const bodyValues = new Set(all.filter(field => isHtmlBody(field.path, field.value)).map(field => field.value));
  const texts = details.flatMap((detail) => detailTexts(detail.value));
  const isShown = (part: string): boolean => isLongText({ text: part })
    ? texts.some((text) => text.includes(part))
    : texts.some((text) => containsWord({ text, word: part }));
  const missing = all.filter((field) => !field.parts.every(isShown));
  const needed = new Set(missing.filter(field => approvalArgumentKind({ path: field.path })
    || field.parts.some(text => isLongText({ text }))));
  const names = detailsAreComplete ? []
    : missing.filter(field => !needed.has(field))
      .map(field => field.path ? fieldLabel(field, labels) : approvalText({ locale, key: 'Input' }));
  return [
    ...details.flatMap(detail => bodyRows(detail, bodyValues.has(detail.value) ? 'body' : detail.label)),
    ...[...needed].flatMap(field => fieldRows({ field, labels, locale })),
    ...(names.length ? [{ label: approvalText({ locale, key: 'Not shown above' }), value: names.join(', ') }] : []),
  ];
}

/** Up to {@link MAX_ROWS} fields in input order; long texts are picked first so a message is not the one
 * dropped. The budget only limits secondary arguments. A recipient must never disappear past the cutoff. */
function pickFields({ all }: { all: readonly Field[] }, _options = {}): Field[] {
  const rank = (field: Field): number => Number(field.parts.some((text) => isLongText({ text })));
  const picked = new Set(all.filter(field => approvalArgumentKind({ path: field.path })));
  for (const field of [...all].sort((a, b) => rank(b) - rank(a))) {
    if (picked.size >= MAX_ROWS) break;
    picked.add(field);
  }
  return all.filter((field) => picked.has(field));
}

/** The open rows of an approval card, and how many arguments are only under Details.
 * @complexity O(n * (depth + d)) for n input bytes and d host detail texts. */
export function approvalRows(
  { input, details, labels, locale }: { input: unknown; details: readonly SurfaceDetail[]; labels: Labels; locale: string },
  options: { detailsAreComplete?: boolean; hasSummary?: boolean } = {},
): { details: readonly SurfaceDetail[]; deferred?: readonly SurfaceDetail[]; more?: string } {
  const all = fields({ value: input });
  // Longer code needs a full disclosure when the host already supplies readable context.
  const withheld = new Set(options.hasSummary || details.length ? all.filter(field => isLongCode(field.path, field.value)) : []);
  const code = new Set([...withheld].map(field => field.value));
  const readable = all.filter(field => !withheld.has(field));
  // Use the original detail count so a host that only supplied code still has its complete-rows flag honored.
  if (details.length) {
    const closed = new Set(details.filter(row => code.has(row.value) || isLongCode(row.label, row.value, row.format)));
    return {
      details: afterHostRows({ all: readable, details: details.filter(row => !closed.has(row)), labels, locale }, options),
      deferred: [...closed].filter(row => !code.has(row.value)),
    };
  }
  const picked = pickFields({ all: readable });
  const rest = all.length - picked.length;
  return {
    details: picked.flatMap((field) => fieldRows({ field, labels, locale })),
    ...(rest ? { more: copy({ locale, key: '{count} more fields', count: rest }) } : {}),
  };
}

type ApprovalRow = SurfaceDetail & { approvalKind?: 'header' | 'body' };

/** Plain text the default rendering would cut behind "Show more" stays whole on an approval card. */
function proseKind(detail: SurfaceDetail): 'body' | undefined {
  const { value, format } = detail;
  if (typeof value !== 'string' || (format !== undefined && format !== 'text')) return undefined;
  if (value.length <= 400 && value.split(/\r\n|\r|\n/).length <= 8) return undefined;
  return codeKind({ value, path: detail.label }) === undefined ? 'body' : undefined;
}

/** Match by the original path even when schema titles are translated. Host summaries can
 * mention a value in passing or fold it inside another row, so only whole rows count here. */
export function confirmationRows({ details, input }: {
  details: readonly SurfaceDetail[]; input: SurfaceDetail | undefined;
}): ApprovalRow[] {
  const rows: ApprovalRow[] = details.map(detail => {
    const kind = (input ? approvalArgumentKind({ path: detail.label }) : undefined) ?? proseKind(detail);
    return kind ? { ...detail, approvalKind: kind } : { ...detail };
  });
  if (!input) return rows;
  // Generic approvals carry the redacted input and schema labels together.
  // Federated rows already use the argument paths as labels.
  if (!input.labels) return rows;
  const byValue = new Map(rows.map(row => [JSON.stringify([row.label, row.value]), row]));
  for (const field of fields({ value: input.value })) {
    const { path, value } = field;
    const approvalKind = approvalArgumentKind({ path });
    if (!approvalKind || typeof value !== 'string') continue;
    const label = fieldLabel(field, input.labels);
    const match = byValue.get(JSON.stringify([label, value]));
    if (match) match.approvalKind = approvalKind;
    else rows.push({ label, value, approvalKind });
  }
  return rows;
}
