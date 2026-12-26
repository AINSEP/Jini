import type { MemoryField, MemoryScalarType } from './field-types.js';
import { fieldValue } from './field-values.js';

const NUMBER = /^(-?(?:0|[1-9]\d*)(?:\.\d+)?)(?: (USD|EUR|GBP|JPY|CAD|AUD|CHF|kg|g|lb|oz|km|cm|mm|m|ml|s|ms|h|min))?$/u;
const ZONED = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/u;
const LEGACY_KEYS = new Set(['name', 'description', 'type']);
const SKIPPED = new Set(['createdAt', 'updatedAt', 'deletedAt']);

function temporalType(value: string): MemoryScalarType | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) return 'date';
  if (/^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/u.test(value)) return 'time';
  if (ZONED.test(value)) return 'date-time';
  if (/^-?P[\dT]/u.test(value)) return 'duration';
  return undefined;
}

function scalar(name: string, raw: unknown): MemoryField | undefined {
  if (typeof raw === 'boolean') return { name, type: 'boolean', value: raw };
  if (typeof raw === 'number') return { name, type: 'number', value: raw };
  if (typeof raw !== 'string') return undefined;
  const typed = temporalType(raw.trim());
  return typed ? { name, type: typed, value: raw.trim() } : { name, type: 'text', value: raw };
}

function list(name: string, value: string): MemoryField | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 64) return undefined;
    const items = parsed.map(item => scalar(name, item));
    const first = items[0];
    if (!first || first.type === 'list' || !items.every(item => item?.type === first.type)) return undefined;
    const values = items.map(item => item!.value) as readonly (string | number | boolean)[];
    return { name, type: 'list', itemType: first.type, value: values };
  } catch {
    return undefined;
  }
}

function infer(name: string, value: string): MemoryField {
  const word = value.trim();
  if (word === 'true' || word === 'false') return { name, type: 'boolean', value: word === 'true' };
  const numeric = NUMBER.exec(word);
  if (numeric) return { name, type: 'number', value: Number(numeric[1]), ...(numeric[2] ? { unit: numeric[2] } : {}) };
  const field = word.startsWith('[') ? list(name, word) : scalar(name, value);
  return field ?? { name, type: 'text', value };
}

function metadata(markdown: string): readonly string[] {
  const lines = markdown.split(/\r?\n/u);
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    return end < 0 ? [] : lines.slice(1, end);
  }
  // Plain Markdown may start with a short field block before its first paragraph.
  const start = lines[0]?.startsWith('# ') ? 1 : 0;
  const block = lines.slice(start).join('\n').trimStart().split(/\n\s*\n/u, 1)[0];
  const candidates = block?.split('\n') ?? [];
  return candidates.every(line => /^[^:\s][^:]{0,79}:[ \t].*$/u.test(line)) ? candidates : [];
}

function validated(field: MemoryField, original: string): MemoryField {
  try {
    fieldValue(field, field.value, 'UTC');
    return field;
  } catch {
    return { name: field.name, type: 'text', value: original };
  }
}

/** Keep the original body and only extract flat, unambiguous metadata. */
export function inferMarkdownFields(markdown: string, legacy: boolean): MemoryField[] {
  const fields = new Map<string, MemoryField>();
  const duplicates = new Set<string>();
  for (const line of metadata(markdown)) {
    const colon = line.indexOf(':');
    if (colon < 1 || /^\s/u.test(line)) continue;
    const name = line.slice(0, colon).trim();
    if (!name || SKIPPED.has(name) || (legacy && LEGACY_KEYS.has(name))) continue;
    if (fields.has(name)) duplicates.add(name);
    const original = line.slice(colon + 1).replace(/^ /u, '');
    fields.set(name, validated(infer(name, original), original));
  }
  return [...fields.values()].filter(field => !duplicates.has(field.name));
}
