import type { SurfaceDetail } from '@jini-ai/core/contracts/cards';
export type { SurfaceDetail } from '@jini-ai/core/contracts/cards';
/** Shared value presentation for confirmation, form and outcome details. Never interprets HTML. */
import { escapeHtml } from '@jini-ai/core/text';
import { approvalFieldLabel } from '@jini-ai/core';
import { isStylesheet } from './is-stylesheet.js';

type ValueContext = { value: unknown; path: string; labels: Readonly<Record<string, string>>; format?: SurfaceDetail['format'] };
type DiffContext = ValueContext & { previous: unknown };

/** Native details owns keyboard interaction; mirror its state for explicit ARIA consumers. */
export const DETAIL_DISCLOSURE_SCRIPT = `document.addEventListener("toggle", function (event) {
  var disclosure = event.target;
  if (!disclosure.matches || !disclosure.matches("details.mcpui-detail-disclosure")) return;
  disclosure.querySelector("summary").setAttribute("aria-expanded", disclosure.open ? "true" : "false");
}, true);`;

/** Humanized English fallback; caller labels remain verbatim. @complexity O(k) key length. */
export function surfaceDetailLabel({ key, path, labels }: { key: string; path: string; labels: ValueContext['labels'] }, _options = {}): string {
  return Object.hasOwn(labels, path) ? labels[path]! : approvalFieldLabel({ name: key });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function disclosure({ summary, body, kind = '' }: { summary: string; body: string; kind?: string }, _options = {}): string {
  return `<details class="mcpui-detail-disclosure ${kind}"><summary aria-expanded="false">${escapeHtml({ text: summary })}</summary>${body}</details>`;
}

/** JSON scalar display; missing override values use the same empty marker as null. */
function scalarText({ value }: { value: unknown }, _options = {}): string {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  return String(value);
}

/** How much of a plain string is shown before the rest goes behind Show more. */
const PREVIEW_CHARACTERS = 400;
const PREVIEW_LINES = 8;

function isJson({ value }: { value: string }, _options = {}): boolean {
  if (!/^\s*[[{]/.test(value)) return false;
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

/** Text that opens with a tag, comment or doctype. */
export function isHtml({ value }: { value: string }, _options = {}): boolean {
  return /^\s*<(?:!doctype\b|!--|[a-z][a-z0-9-]*(?:\s|\/?>))/i.test(value);
}

/** Classifies content for a disclosure, preserving the original text bytes in the body. */
// Only content that is clearly code may stay closed; anything that could be a message is shown.
export function codeKind({ value, path, format }: { value: string; path: string; format?: SurfaceDetail['format'] }, _options = {}): string | undefined {
  if (/css$/i.test(path) || isStylesheet({ value })) return 'CSS';
  if (isHtml({ value })) return 'HTML';
  if (isJson({ value })) return 'JSON';
  return format === 'code' ? 'Code' : undefined;
}

function counted({ count, noun }: { count: number; noun: string }, _options = {}): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Where the open preview stops: the character or line limit, never inside a surrogate pair. */
function previewEnd({ value }: { value: string }, _options = {}): number {
  const lineBreak = [...value.matchAll(/\r\n|\r|\n/g)][PREVIEW_LINES - 1];
  const end = Math.min(value.length, PREVIEW_CHARACTERS, lineBreak?.index ?? value.length);
  return /[\uD800-\uDBFF]/.test(value.charAt(end - 1)) ? end - 1 : end;
}

/** Plain text is open, line breaks kept. A cut states how much is hidden beside Show more. */
function renderProse({ value }: { value: string }, _options = {}): string {
  const text = escapeHtml({ text: value });
  const end = previewEnd({ value });
  if (end >= value.length) {
    return value.length <= 80 && !/[\r\n]/.test(value) ? text : `<span class="mcpui-detail-text" style="white-space:pre-wrap">${text}</span>`;
  }
  const cut = counted({ count: Array.from(value.slice(end)).length, noun: 'more character' });
  return `<details class="mcpui-detail-disclosure mcpui-detail-long"><summary aria-expanded="false"><span class="mcpui-detail-preview">${escapeHtml({ text: value.slice(0, end) })}</span><span class="mcpui-detail-cut">${cut}</span> <span class="mcpui-detail-more">Show more</span><span class="mcpui-detail-less">Show less</span></summary><div class="mcpui-detail-full">${text}</div></details>`;
}

/** Escapes all text once at the HTML sink. Code is closed under its kind and length. */
function renderText({ value, path, format }: { value: string; path: string; format?: SurfaceDetail['format'] }, _options = {}): string {
  const kind = codeKind({ value, path, format });
  if (!kind) return renderProse({ value });
  const lines = counted({ count: value.split(/\r\n|\r|\n/).length, noun: 'line' });
  const length = counted({ count: Array.from(value).length, noun: 'character' });
  return disclosure({ summary: `${kind} · ${lines} · ${length}`, body: `<pre class="mcpui-code">${escapeHtml({ text: value })}</pre>`, kind: 'mcpui-detail-code' });
}

/** Arrays keep scalar items compact; nested or long items use readable bullet rows. */
function renderArray({ value, ...context }: ValueContext & { value: readonly unknown[] }, _options = {}): string {
  if (value.length === 0) return '<span class="mcpui-detail-value">—</span>';
  const compact = value.every(item => item === null || ['boolean', 'number', 'string'].includes(typeof item))
    && value.every(item => String(item).length <= 80 && !/[\r\n<{[]/.test(String(item)));
  if (compact) return renderText({ ...context, value: value.map(item => scalarText({ value: item })).join(', ') });
  const items = value.map((item, index) => {
    const path = context.path ? `${context.path}.${index}` : String(index);
    return `<li>${renderValue({ ...context, value: item, path })}</li>`;
  });
  const rest = items.length <= 5 ? '' : disclosure({ summary: `Show more (${items.length - 5} items)`, body: `<ul class="mcpui-detail-array">${items.slice(5).join('')}</ul>` });
  return `<ul class="mcpui-detail-array">${items.slice(0, 5).join('')}</ul>${rest}`;
}

function objectRow({ key, context, body }: { key: string; context: ValueContext; body: string }, _options = {}): string {
  return `<div class="mcpui-detail-row"><dt>${escapeHtml({ text: surfaceDetailLabel({ key, path: context.path, labels: context.labels }) })}</dt><dd>${body}</dd></div>`;
}

/** Nested objects stay definition lists, indented once per actual group. @complexity O(n) rendered bytes. */
function renderObject({ value, ...context }: ValueContext & { value: Record<string, unknown> }, _options = {}): string {
  const entries = Object.entries(value);
  if (entries.length === 0) return '<span class="mcpui-detail-value">—</span>';
  const rows = entries.map(([key, item]) => {
    const child = { ...context, value: item, path: context.path ? `${context.path}.${key}` : key };
    return objectRow({ key, context: child, body: renderValue(child) });
  }).join('');
  return `<dl class="mcpui-detail-group">${rows}</dl>`;
}

/** Pure recursive rendering, O(n) in output bytes and O(depth) traversal stack; no external I/O. */
function renderValue(context: ValueContext, _options = {}): string {
  const { value } = context;
  if (Array.isArray(value)) return renderArray({ ...context, value });
  if (isRecord(value)) return renderObject({ ...context, value });
  if (typeof value === 'string' && value !== '') return renderText({ ...context, value });
  return escapeHtml({ text: scalarText({ value }) });
}

/** Object order is immaterial; array order and missing keys matter to an approval diff. */
function equalValue({ before, after }: { before: unknown; after: unknown }, _options = {}): boolean {
  if (Object.is(before, after)) return true;
  if (Array.isArray(before) && Array.isArray(after)) {
    return before.length === after.length && before.every((item, index) => equalValue({ before: item, after: after[index] }));
  }
  if (!isRecord(before) || !isRecord(after)) return false;
  const keys = Object.keys(before);
  return keys.length === Object.keys(after).length && keys.every(key => Object.hasOwn(after, key) && equalValue({ before: before[key], after: after[key] }));
}

/** A missing JSON key must never read an inherited property such as __proto__ or constructor. */
function ownValue({ record, key }: { record: Record<string, unknown>; key: string }, _options = {}): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Presence needs its own label: null and missing otherwise both display an empty marker. */
function renderFieldDiff({ child, previous, value, key }: {
  child: DiffContext; previous: Record<string, unknown>; value: Record<string, unknown>; key: string;
}, _options = {}): string {
  const body = renderDiff(child);
  if (Object.hasOwn(previous, key) && Object.hasOwn(value, key)) return body;
  const label = Object.hasOwn(value, key) ? 'Added' : 'Removed';
  return `<span class="mcpui-hint">${label}</span>${body}`;
}

/** Partition by equality before rendering so unchanged fields never crowd out changes.
 * @complexity O(n * depth) worst-case nested comparison work; O(n) markup space. No reads or mutation. */
function renderObjectDiff(context: DiffContext & { previous: Record<string, unknown>; value: Record<string, unknown> }, _options = {}): string {
  const { previous, value } = context;
  const keys = [...new Set([...Object.keys(value), ...Object.keys(previous)])];
  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const key of keys) {
    const child = { ...context, previous: ownValue({ record: previous, key }), value: ownValue({ record: value, key }), path: context.path ? `${context.path}.${key}` : key };
    const same = Object.hasOwn(previous, key) === Object.hasOwn(value, key) && equalValue({ before: child.previous, after: child.value });
    const body = same ? renderValue(child) : renderFieldDiff({ child, previous, value, key });
    (same ? unchanged : changed).push(objectRow({ key, context: child, body }));
  }
  const rest = unchanged.length === 0 ? '' : disclosure({ summary: `Unchanged fields (${unchanged.length})`, body: `<dl class="mcpui-detail-group">${unchanged.join('')}</dl>`, kind: 'mcpui-detail-unchanged' });
  const changes = changed.length === 0 ? '' : `<dl class="mcpui-detail-group">${changed.join('')}</dl>`;
  return changes + rest || '<span class="mcpui-detail-value">—</span>';
}

/** Recurse only through object pairs; atomic and array updates show explicit before/after values. */
function renderDiff(context: DiffContext, _options = {}): string {
  if (isRecord(context.previous) && isRecord(context.value)) return renderObjectDiff({ ...context, previous: context.previous, value: context.value });
  return `<div class="mcpui-detail-change"><div><span class="mcpui-hint">Before</span>${renderValue({ ...context, value: context.previous })}</div><div><span class="mcpui-hint">After</span>${renderValue(context)}</div></div>`;
}

/** Keep the complete escaped value in the scroll area. A character preview can split
 * an address, and wrapping means even one logical line can fill a small card. */
function renderApprovalText(value: string, kind: 'header' | 'body'): string {
  const text = escapeHtml({ text: value });
  if (kind === 'header') return `<span class="mcpui-detail-text" style="white-space:pre-wrap">${text}</span>`;
  return `<details class="mcpui-detail-disclosure mcpui-detail-long"><summary aria-expanded="false"><span class="mcpui-detail-preview" tabindex="0" style="max-height:14rem;overflow-y:auto">${text}</span><span class="mcpui-detail-more">Show more</span><span class="mcpui-detail-less">Show less</span></summary><div class="mcpui-detail-full">${text}</div></details>`;
}

/** One reusable detail body. Raw JSON is escaped text, never a script or HTML fragment.
 * @returns HTML for JSON-compatible caller data; JSON.stringify errors propagate for invalid data.
 * @complexity O(n * depth) with a previous snapshot, otherwise O(n), in serialized bytes. */
export function renderStructuredDetail({ detail }: { detail: SurfaceDetail & { approvalKind?: 'header' | 'body' } }, _options = {}): string {
  if (detail.approvalKind && typeof detail.value === 'string' && !Object.hasOwn(detail, 'previous')) {
    return renderApprovalText(detail.value, detail.approvalKind);
  }
  return renderDefaultDetail(detail);
}

/** The address itself is the link text, so the person sees where it goes before opening it. */
function renderLink(address: string): string | undefined {
  if (!/^https?:\/\/\S+$/i.test(address) || !URL.canParse(address)) return undefined;
  const shown = address.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');
  return `<a class="mcpui-link" href="${escapeHtml({ text: address })}" target="_blank" rel="noopener noreferrer">${escapeHtml({ text: shown })}</a>`;
}

function renderDefaultDetail(detail: SurfaceDetail): string {
  if (detail.format === 'link' && typeof detail.value === 'string' && !Object.hasOwn(detail, 'previous')) {
    const link = renderLink(detail.value);
    if (link) return link;
  }
  const context: ValueContext = { value: detail.value, path: '', labels: detail.labels ?? {}, format: detail.format };
  const hasPrevious = Object.hasOwn(detail, 'previous');
  const body = hasPrevious ? renderDiff({ ...context, previous: detail.previous }) : renderValue(context);
  const raw = hasPrevious ? { previous: detail.previous, value: detail.value } : detail.value;
  const showRaw = hasPrevious || (typeof detail.value === 'object' && detail.value !== null) || body.startsWith('<details ');
  if (!showRaw) return body;
  return body + disclosure({ summary: 'View raw', body: `<pre class="mcpui-code">${escapeHtml({ text: JSON.stringify(raw, null, 2) })}</pre>`, kind: 'mcpui-detail-raw' });
}
