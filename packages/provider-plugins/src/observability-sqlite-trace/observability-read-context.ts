/**
 * @file What the observability reads share: one read snapshot, the conditions a query adds, and row
 * values. A value the file does not hold is `null`, never `0` and never an empty string.
 */
import type { JobStuckLimits, ObservabilityQuery, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceRow, SqlValue } from './contract.js';
import { boundedLimit, launchConditions, windowOf, withTraceFile, type Query, type TraceTimingSource } from './timings.js';

export interface TraceObservabilitySource extends TraceTimingSource {
  stuck?: JobStuckLimits | undefined;
  productApp?: string;
  productRecording?: boolean;
  showAiCost?: boolean;
}

export interface ReadContext {
  readonly query: Query;
  /** The tables this file holds; signal tables appear with their first row. */
  readonly tables: ReadonlySet<string>;
  readonly hasLaunches: boolean;
  readonly now: number;
  /** The most rows a read that adds up or groups will look at. */
  readonly scanLimit: number;
  readonly showAiCost?: boolean;
}

const DEFAULT_SCAN_LIMIT = 50_000;

export function read<T>(source: TraceObservabilitySource, work: (context: ReadContext) => T): Promise<T> {
  return withTraceFile(source, (query, shape) => work(makeReadContext(query, shape, source)));
}

export function makeReadContext(query: Query, { hasLaunches }: { hasLaunches: boolean }, source: TraceObservabilitySource): ReadContext {
  return {
    query, hasLaunches, showAiCost: source.showAiCost === true,
    tables: new Set(query("SELECT name FROM sqlite_master WHERE type = 'table'").map(row => String(row.name))),
    now: (source.now ?? Date.now)(),
    scanLimit: source.maxSamples ?? DEFAULT_SCAN_LIMIT,
  };
}

export interface Condition { readonly sql: string; readonly params: readonly SqlValue[] }

export function all(conditions: readonly (Condition | undefined)[]): Condition {
  const used = conditions.filter(condition => condition !== undefined);
  return {
    sql: used.map(({ sql }) => `(${sql})`).join(' AND ') || '1',
    params: used.flatMap(({ params }) => params),
  };
}

export function equals(column: string, value: string | undefined): Condition | undefined {
  return value === undefined ? undefined : { sql: `${column} = ?`, params: [value] };
}

export function oneOf(column: string, values: readonly string[] | undefined): Condition | undefined {
  return values === undefined ? undefined
    : { sql: `${column} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(values)] };
}

export function within(column: string, query: ObservabilityQuery, { now }: ReadContext): Condition {
  return { sql: `${column} BETWEEN ? AND ?`, params: windowOf(query, () => now) };
}

/** A file that never recorded a launch has nothing a version can match. */
export function ofVersion(column: string, filter: ObservabilityQuery, { hasLaunches }: ReadContext): Condition | undefined {
  const { sql, params } = launchConditions(filter);
  if (!sql.length) return undefined;
  return hasLaunches
    ? { sql: `${column} IN (SELECT launch_id FROM launches WHERE ${sql.join(' AND ')})`, params }
    : { sql: '0', params: [] };
}

export function limitOf({ limit }: ObservabilityQuery, fallback: number, max: number): number {
  return boundedLimit({ limit, fallback, max });
}

export function page<Row>(rows: readonly Row[], limit: number): ObservabilityRows<Row> {
  return { rows: rows.slice(0, limit), truncated: rows.length > limit };
}

export const none = <Row>(): ObservabilityRows<Row> => ({ rows: [], truncated: false });

export function numberOf(value: SqliteTraceRow[string] | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

export function textOf(value: SqliteTraceRow[string] | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

/** `null` when nobody recorded any of them. */
export function sumOf(values: readonly (number | null)[]): number | null {
  const known = values.filter(value => value !== null);
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0);
}

/** Nearest rank: the smallest value with at least `share` percent of the values at or below it. */
export function percentile(values: readonly (number | null)[], share: number): number | null {
  const sorted = values.filter(value => value !== null).sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * share / 100) - 1)] ?? null;
}
