import type { SqliteTraceDatabase, SqliteTraceRow, SqlValue } from './contract.js';

export type TraceQuery = Pick<SqliteTraceDatabase, 'query'>;
type Key = readonly (string | number)[];
export type TraceContinuation<Section extends string> = Readonly<Partial<Record<Section, Key>>>;
export interface TracePageOptions<Section extends string> {
  readonly continuation?: TraceContinuation<Section> | undefined;
}

interface Entry {
  readonly row: SqliteTraceRow;
  readonly key: Key;
}

export interface TraceScopeQuery {
  readonly cte: string;
  readonly params: readonly SqlValue[];
}

interface Source {
  readonly table: string;
  readonly columns: string;
  readonly keys: readonly string[];
  readonly predicate?: string;
}

export const TRACE_PAGE_SIZE = 100;

// Split nullable times into two keys so that the tuple comparison can cross into undated rows.
export function timeKeys(column: string): readonly string[] {
  return [`${column} IS NULL`, `coalesce(${column}, 0)`];
}

function unpack(rows: readonly SqliteTraceRow[], aliases: readonly string[]): Entry[] {
  return rows.map(row => {
    const data = { ...row };
    const key = aliases.map(alias => {
      const value = data[alias] as string | number;
      delete data[alias];
      return value;
    });
    return { row: data, key };
  });
}

export class TraceContinuationError extends Error {
  readonly code = 'sqlite_trace_invalid_continuation';
  constructor(section: string) {
    super(`Invalid SQLite trace continuation for ${section}.`);
  }
}

export async function queryPage(db: TraceQuery, scope: TraceScopeQuery, source: Source, after?: Key): Promise<Entry[]> {
  const { table, columns, keys, predicate = '1' } = source;
  const aliases = keys.map((_, index) => `_trace_key_${index}`);
  const projection = keys.map((key, index) => `${key} AS ${aliases[index]}`).join(', ');
  // The cursor is exclusive and every key is non-null, including for undated rows.
  const seek = after ? `AND (${keys.join(', ')}) > (${keys.map(() => '?').join(', ')})` : '';
  const rows = await db.query({
    sql: `${scope.cte} SELECT ${columns}, ${projection} FROM ${table} AS r
      WHERE ${predicate} ${seek} ORDER BY ${aliases.join(', ')} LIMIT ?`,
    params: [...scope.params, ...(after ?? []), TRACE_PAGE_SIZE + 1],
  });
  return unpack(rows, aliases);
}

function compareKey(left: Key, right: Key): number {
  for (const [index, value] of left.entries()) {
    const other = right[index]!;
    if (value === other) continue;
    // Match SQLite's BINARY collation even for identifiers outside ASCII.
    if (typeof value === 'string') return Buffer.compare(Buffer.from(value), Buffer.from(String(other)));
    return value - Number(other);
  }
  return 0;
}

export function mergePages(pages: readonly Entry[][]): Entry[] {
  return pages.flat().sort((left, right) => compareKey(left.key, right.key));
}

export class TracePage<Section extends string> {
  readonly next: Partial<Record<Section, Key>> = {};

  constructor(private readonly options: TracePageOptions<Section>) {}

  async take<T>(
    section: Section, width: number, read: (after?: Key) => Promise<Entry[]>, project: (row: SqliteTraceRow) => T,
  ): Promise<T[]> {
    const { continuation } = this.options;
    const after = continuation?.[section];
    // Missing sections on a continuation have already been consumed.
    if (continuation && after === undefined) return [];
    if (after !== undefined && !validKey(after, width)) throw new TraceContinuationError(section);
    const rows = await read(after);
    const page = rows.slice(0, TRACE_PAGE_SIZE);
    const last = page.at(-1);
    // A lookahead makes the continuation absent on the exact final page.
    if (last && rows.length > page.length) this.next[section] = last.key;
    return page.map(({ row }) => project(row));
  }

  get continuation(): { continuation?: TraceContinuation<Section> } {
    return Object.keys(this.next).length ? { continuation: this.next } : {};
  }
}

function validKey(key: Key, width: number): boolean {
  return Array.isArray(key) && key.length === width &&
    Array.from(key).every(value => typeof value === 'string' || Number.isFinite(value));
}
