import { checkedTableLimits } from './table-retention.js';
import { queryThreshold } from './query-threshold.js';
import { PluginProviderStartupError } from '@jini-ai/core/contracts/plugin-sdk';
import type { TraceSqliteSynchronous } from '@jini-ai/core/contracts/observability';
import type { AiContentCapture } from '@jini-ai/core/contracts/ai-trace';
import type { TraceRetention } from './retention.js';
import type { SqliteTraceTags } from './contract.js';
import type { TraceErrorText } from '@jini-ai/core/errors/group';

/** The settings shared by both provider entries of this plugin. */
export interface SqliteTraceSettings extends SqliteTraceTags {
  readonly path: string;
  readonly synchronous?: TraceSqliteSynchronous;
  readonly capture: AiContentCapture;
  /** Absent keeps masked error text. */
  readonly errorText?: TraceErrorText;
  readonly retention?: TraceRetention;
  /** Read by the observability entry only. Absent records every query. */
  readonly recordDbQueries?: 'failed' | 'every' | number;
  readonly repeatedQueryThreshold?: number;
}

/** A host registered the plugin without a required binding. Plain words; `details` is what Copy details shows. */
export class SqliteTraceProviderConfigError extends PluginProviderStartupError {
  readonly code = 'observability_sqlite_trace_driver_missing' as const;
  readonly details: string;
  constructor(required: { readonly details: string }, _optional: Record<string, never> = {}) {
    super({ reason: 'The SQLite trace provider requires a SQLite driver.', action: 'Pass an open function in the SQLite trace provider options.' });
    this.details = required.details;
  }
}

function textOf({ value, name }: { value: unknown; name: string }, { fallback }: { fallback?: string } = {}): string {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} must be a non-empty string`);
  return value.trim();
}

function captureOf({ value }: { value: unknown }): AiContentCapture {
  const capture = value === undefined ? 'metadata' : value;
  if (capture === 'off' || capture === 'metadata' || capture === 'full') return capture;
  throw new TypeError("capture must be 'off', 'metadata' or 'full'");
}

/** Unset or empty stays unset, so the store keeps its default, the masked message. `'capture'` is the
 * settings form's choice to follow the capture level instead. */
function errorTextOf({ value, capture }: { value: unknown; capture: AiContentCapture }): TraceErrorText | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === 'capture') return capture === 'full' ? 'redacted' : 'type';
  if (value === 'type' || value === 'redacted') return value;
  throw new TypeError("errorText must be 'capture', 'type' or 'redacted'");
}

class SqliteTraceDbFilterConfigError extends RangeError {
  readonly code = 'sqlite_trace_invalid_db_filter' as const;
}

function recordDbQueriesOf({ value }: { value: unknown }): 'failed' | 'every' | number | undefined {
  if (value === undefined || value === '' || value === 'all') return undefined;
  if (value === 'failed' || value === 'every') return value;
  return queryDuration(value);
}

function queryDuration(value: unknown): number {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof number === 'number' && Number.isSafeInteger(number) && number >= 1) return number;
  throw new SqliteTraceDbFilterConfigError("recordDbQueries must be 'all', 'every', 'failed' or a positive number of milliseconds.");
}

class SqliteTraceRetentionConfigError extends RangeError {
  readonly code = 'sqlite_trace_invalid_retention' as const;
}

function positiveSetting(value: unknown, name: string, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  // The settings dialog supplies decimal text; programmatic hosts may pass a number.
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
    throw new SqliteTraceRetentionConfigError(`${name} must be a positive integer.`);
  }
  return number;
}

export const defaultTraceRetention = {
  maxAgeMs: 7 * 24 * 60 * 60 * 1_000,
  maxBytes: 50 * 1024 * 1024,
} satisfies TraceRetention;

function readRetention(settings: Readonly<Record<string, unknown>>): TraceRetention | undefined {
  const { maxAgeMs, maxBytes } = settings;
  const tableLimits = checkedTableLimits(settings.tableLimits);
  const strict = settings.strictOldestFirst;
  const strictOldestFirst = strict === true || strict === 'true';
  if (!strictOldestFirst && !tableLimits && [maxAgeMs, maxBytes].every(value => value === undefined || value === '')) return;
  return {
    ...(strictOldestFirst ? { strictOldestFirst } : {}),
    ...(tableLimits && { tableLimits }),
    maxAgeMs: positiveSetting(maxAgeMs, 'maxAgeMs', defaultTraceRetention.maxAgeMs),
    maxBytes: positiveSetting(maxBytes, 'maxBytes', defaultTraceRetention.maxBytes),
  };
}

/** Preserve an opener's default when the host supplies no durability override. */
export function sqliteDurabilityOptions(synchronous: TraceSqliteSynchronous | undefined) {
  return synchronous === undefined ? {} : { synchronous };
}

function synchronousOf(value: unknown): TraceSqliteSynchronous | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === 'off' || value === 'normal' || value === 'full' || value === 'extra') return value;
  throw new TypeError("synchronous must be 'off', 'normal', 'full' or 'extra'");
}

/** Reads the manifest settings, defaulting only the tags (`app`, `scenario`, `commit`). */
export function readSqliteTraceConfiguration(required: { readonly settings: Readonly<Record<string, unknown>> }, _optional: Record<string, never> = {}): SqliteTraceSettings {
  const { settings } = required;
  const path = textOf({ value: settings.path, name: 'path' });
  const retention = readRetention(settings);
  const synchronous = synchronousOf(settings.synchronous);
  const recordDbQueries = recordDbQueriesOf({ value: settings.recordDbQueries });
  const capture = captureOf({ value: settings.capture });
  const errorText = errorTextOf({ value: settings.errorText, capture });
  return {
    path,
    ...(retention === undefined ? {} : { retention }),
    ...sqliteDurabilityOptions(synchronous),
    ...(recordDbQueries === undefined ? {} : { recordDbQueries }),
    // Keep the settings shape stable for existing configurations with no override.
    ...(settings.repeatedQueryThreshold === undefined ? {} : { repeatedQueryThreshold: queryThreshold(settings.repeatedQueryThreshold) }),
    app: textOf({ value: settings.app, name: 'app' }, { fallback: 'jini' }),
    scenario: textOf({ value: settings.scenario, name: 'scenario' }, { fallback: 'default' }),
    commit: textOf({ value: settings.commit, name: 'commit' }, { fallback: 'unknown' }),
    capture,
    ...(errorText === undefined ? {} : { errorText }),
  };
}
