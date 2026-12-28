/**
 * @module tool-readable
 * Turns a tool payload into plain text for a person when its JSON would not read: escaped line
 * breaks and quotes, JSON packed inside a string, or a payload storage shortened. A payload with
 * none of those keeps its ordinary pretty-printed JSON.
 */
import { TRUNCATED_INPUT_KEY, TRUNCATED_MARKER, type TruncatedToolInput } from './persisted-events.js';
import type { RedactUserText } from './user-text-redaction.js';

/** The note `persistedToolInput` appends to a shortened string. */
const CUT_NOTE = /\.\.\.\[jini: truncated before persisting; kept (\d+) of (\d+) characters \(\d+ bytes\)\]/g;
/** Deeper nesting than this is printed as JSON, so a hostile payload cannot exhaust the stack. */
const MAX_DEPTH = 40;

function nestedJson(text: string): object | undefined {
  const trimmed = text.trim();
  if (trimmed[0] !== '{' && trimmed[0] !== '[') return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return value !== null && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined; // Code or a template that only starts like JSON is shown as written.
  }
}

function isStandIn(value: object): value is TruncatedToolInput {
  return (value as Record<string, unknown>)[TRUNCATED_INPUT_KEY] === 1;
}

function hardToRead(value: unknown, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  if (typeof value === 'string') return /[\n\t"\\]/.test(value) || value.includes(TRUNCATED_MARKER) || nestedJson(value) !== undefined;
  if (value === null || typeof value !== 'object') return false;
  return isStandIn(value) || Object.values(value).some(item => hardToRead(item, depth + 1));
}

function readableString(text: string): string {
  return text.replace(CUT_NOTE, (_note, kept: string, total: string) => `… (shortened: the first ${kept} of ${total} characters were kept)`);
}

/** A stand-in's preview is cut JSON, so it cannot be parsed; its escapes are undone in place. */
function standInText(value: TruncatedToolInput): string {
  const preview = String(value.preview).replace(/\\([nt"\\])/g, (_match, code: string) => code === 'n' ? '\n' : code === 't' ? '\t' : code);
  return `Too large to keep in full (${value.originalChars} characters). It begins:\n${readableString(preview)}`;
}

function indent(text: string): string {
  return text.replace(/^/gm, '  ');
}

/** A string is unpacked when it holds JSON, else printed as written. */
function stringLines(text: string, depth: number): string {
  const nested = depth < MAX_DEPTH ? nestedJson(text) : undefined;
  return nested ? lines(nested, depth + 1) : readableString(text);
}

/** Whether a field's value goes on its own indented lines. */
function needsBlock(item: unknown, text: string): boolean {
  if (text.includes('\n')) return true;
  const structured: unknown = typeof item === 'string' ? nestedJson(item) : item;
  return structured !== null && typeof structured === 'object' && Object.keys(structured).length > 0;
}

function field(label: string, item: unknown, depth: number): string {
  const text = lines(item, depth + 1);
  return needsBlock(item, text) ? `${label}\n${indent(text)}` : `${label} ${text}`;
}

function lines(value: unknown, depth: number): string {
  if (typeof value === 'string') return stringLines(value, depth);
  if (value === null || typeof value !== 'object' || depth > MAX_DEPTH) return JSON.stringify(value) ?? '';
  if (isStandIn(value)) return standInText(value);
  const list = Array.isArray(value);
  const entries = Object.entries(value);
  if (entries.length === 0) return list ? '[]' : '{}';
  return entries.map(([key, item]) => field(list ? '-' : `${key}:`, item, depth)).join('\n');
}

/**
 * The readable form of a payload's JSON text, or `undefined` when the pretty JSON already reads.
 * Redacts while the text is still JSON, where a labelled secret keeps its quoted shape.
 * @complexity O(n) in the text length for bounded nesting.
 */
export function readablePayload({ json, redact }: { json: string; redact: RedactUserText }): string | undefined {
  const value = nestedJson(json);
  if (value === undefined || !hardToRead(value, 0)) return undefined;
  const safe = redact({ text: JSON.stringify(value, null, 2) }).text;
  const parsed = nestedJson(safe);
  // A redactor that leaves the JSON unreadable as JSON has its own output shown instead.
  return parsed ? lines(parsed, 0) : safe;
}
