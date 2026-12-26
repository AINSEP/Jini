import { redactSecrets } from '@jini-ai/core/redaction';
import { ToolInputError } from '@jini-ai/core/tool-input-errors';
import { NOTE_KINDS } from './index.js';
import type { SaveMemory, MemoryType } from './index.js';

export const MAX_QUERY_LENGTH = 1000;
export const MAX_LIMIT = 100;

export function invalid(message: string): never {
  throw new ToolInputError({ message });
}

export function memoryType(value: unknown): MemoryType {
  if (value === 'note' || value === 'procedure') return value;
  return invalid('type must be note or procedure.');
}

export function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') return invalid(`${field} must be a string.`);
  if (value.length > max) return invalid(`${field} must be at most ${max} characters.`);
  if (value.includes('\0')) return invalid(`${field} must not contain NUL characters.`);
  return value;
}

export function nonblank(value: unknown, field: string, max: number): string {
  const result = text(value, field, max);
  return result.trim() || invalid(`${field} must not be blank.`);
}

export function safeValue(value: string): string {
  if (redactSecrets({ input: value }, { redactPii: false }) !== value) {
    return invalid('Memory cannot store API keys, tokens or other credentials. Remove the credential and try again.');
  }
  return value;
}

export function appScope(value: unknown): string | null {
  return value === null ? null : safeValue(nonblank(value, 'appId', 200));
}

export function authorId(value: unknown): string {
  return safeValue(nonblank(value, 'createdBy', 200));
}

function optionalText(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : safeValue(text(value, field, 32_000));
}

function line(value: unknown, field: string, max: number): string {
  const result = nonblank(value, field, max);
  if (/[\r\n]/u.test(result)) return invalid(`${field} must be on a single line.`);
  return safeValue(result);
}

function tags(value: unknown, field = 'tags'): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return invalid(`${field} must be an array of strings.`);
  if (value.length > 32) return invalid(`${field} must contain at most 32 entries.`);
  return value.map(tag => line(tag, field === 'tags' ? 'Each tag' : 'Each alias', 100));
}

function noteKind(value: unknown): typeof NOTE_KINDS[number] | undefined {
  if (value === undefined) return undefined;
  return NOTE_KINDS.find(kind => kind === value) ?? invalid('kind must be preference, location, note, person, project, account or thing.');
}

export function parseSave(input: Record<string, unknown>): SaveMemory {
  const common = {
    id: input.id === undefined ? undefined : nonblank(input.id, 'id', 200),
    title: input.title === undefined ? undefined : line(input.title, 'title', 200),
    tags: tags(input.tags),
    aliases: tags(input.aliases, 'aliases'),
    appId: input.appId === undefined ? undefined : appScope(input.appId),
  };
  if (memoryType(input.type) === 'note') {
    return { ...common, type: 'note', body: optionalText(input.body, 'body'), kind: noteKind(input.kind) };
  }
  return {
    ...common, type: 'procedure',
    whenToUse: optionalText(input.whenToUse, 'whenToUse'),
    steps: optionalText(input.steps, 'steps'),
    watchFor: optionalText(input.watchFor, 'watchFor'),
  };
}

export interface QueryTerms {
  readonly all: string;
  readonly any: string;
}

const COMMON_WORDS = ' a an and are as at be by for from how in is it me of on or that the this to was what when where which who with you your ';

export function queryTerms(value: unknown): QueryTerms | undefined {
  if (value === undefined) return undefined;
  const query = text(value, 'query', MAX_QUERY_LENGTH).normalize('NFC').trim();
  if (!query) return undefined;
  // Keep identifiers and calendar dates in one quoted phrase. Punctuation is never FTS syntax.
  const matches = query.match(/[\p{L}\p{N}\p{Co}]+(?:[_.:/-][\p{L}\p{N}\p{Co}]+)*/gu);
  const words = [...new Set(matches)].slice(0, 24);
  const useful = words.filter(word => !COMMON_WORDS.includes(` ${word.toLowerCase()} `));
  const quote = (word: string) => `"${word}"`;
  const all = words.map(quote).join(' AND ');
  const fallback = useful.map(quote).join(' OR ');
  return { all, any: fallback ? `(${all}) OR (${fallback})` : all };
}

export function resultLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return invalid(`limit must be an integer from 1 to ${MAX_LIMIT}.`);
  return limit;
}

export function browseOffset(offset: number): number {
  if (!Number.isSafeInteger(offset) || offset < 0) return invalid('offset must be a nonnegative integer.');
  return offset;
}
