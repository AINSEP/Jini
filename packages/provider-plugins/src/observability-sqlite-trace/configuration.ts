import { PluginProviderStartupError } from '@jini-ai/core/contracts/plugin-sdk';
import type { AiContentCapture } from '@jini-ai/core/contracts/ai-trace';
import type { SqliteTraceTags } from './contract.js';

/** The settings shared by both provider entries of this plugin. */
export interface SqliteTraceSettings extends SqliteTraceTags {
  readonly path: string;
  readonly capture: AiContentCapture;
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
  const capture = value === undefined ? 'full' : value;
  if (capture === 'off' || capture === 'metadata' || capture === 'full') return capture;
  throw new TypeError("capture must be 'off', 'metadata' or 'full'");
}

/** Reads the manifest settings, defaulting only the tags (`app`, `scenario`, `commit`). */
export function readSqliteTraceConfiguration(required: { readonly settings: Readonly<Record<string, unknown>> }, _optional: Record<string, never> = {}): SqliteTraceSettings {
  const { settings } = required;
  const path = textOf({ value: settings.path, name: 'path' });
  return {
    path,
    app: textOf({ value: settings.app, name: 'app' }, { fallback: 'jini' }),
    scenario: textOf({ value: settings.scenario, name: 'scenario' }, { fallback: 'default' }),
    commit: textOf({ value: settings.commit, name: 'commit' }, { fallback: 'unknown' }),
    capture: captureOf({ value: settings.capture }),
  };
}
