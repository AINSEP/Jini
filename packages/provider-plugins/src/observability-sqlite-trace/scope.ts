/** @file The tag partition every trace read and every retention statement is bound to. */
import type { SqliteTraceDatabase, SqliteTraceTags } from './contract.js';

export const SAME_TAGS = 'app = ? AND scenario = ? AND "commit" = ?';

export type TraceScope = { db: SqliteTraceDatabase; tags: SqliteTraceTags };

export function requiredText(value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('Missing trace scope');
  return value;
}

export function scopeValues({ app, scenario, commit }: SqliteTraceTags) {
  return [app, scenario, commit].map(requiredText);
}
