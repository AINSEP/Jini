import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { PluginProviderResource } from '@jini-ai/core/contracts/plugin-sdk';
import { checkTraceSchema, enableTraceWal } from './node-database.js';
import type { OpenSqliteTraceDatabase } from './contract.js';
import type { SqliteTraceDiagnostic, SqliteTraceFailureObservability } from './failures.js';

export type { SqliteTraceDiagnostic, SqliteTraceFailureFields, SqliteTraceFailureKind, SqliteTraceFailureObservability } from './failures.js';

const require = createRequire(import.meta.url);
const manifestEntry = '@jini-ai/provider-plugins/observability-sqlite-trace';

export interface OpenSqliteTraceSettings {
  path: string;
  app?: string;
  scenario?: string;
  commit?: string;
  capture?: 'off' | 'metadata' | 'full';
  maxAgeMs?: number;
  maxBytes?: number;
}

export interface OpenSqliteTraceOptions {
  /** A trusted provider artifact. Defaults to the manifest shipped with this package. */
  manifestPath?: string;
  exactSecrets?: readonly string[];
  onFailure?(error: unknown, event: SqliteTraceDiagnostic): void;
  failureObservability?: SqliteTraceFailureObservability;
}

export type SqliteTraceProviderLoader = (
  required: {
    manifestPath: string;
    hostSdkVersion: string;
    contract: 'ai_trace' | 'observability';
    id: string;
    settings: Readonly<Record<string, unknown>>;
  },
  options: {
    factoryOptions: Readonly<Record<string, unknown>>;
    validate(required: { provider: unknown }): string | undefined;
  },
) => Promise<PluginProviderResource>;

const contracts = [
  { contract: 'ai_trace', validate: (provider: { provider: unknown }) => hasMethods(provider, ['record']) },
  { contract: 'observability', validate: (provider: { provider: unknown }) => hasMethods(provider, [
    'trackRequest', 'trackDbQuery', 'trackOutboundCall', 'trackAgentRun', 'trackOperation', 'reportError', 'metric',
  ]) },
] as const;

export type SqliteTraceProvidersLoader = (
  required: Omit<Parameters<SqliteTraceProviderLoader>[0], 'contract'> & { contracts: typeof contracts },
  options: Pick<Parameters<SqliteTraceProviderLoader>[1], 'factoryOptions'>,
) => Promise<{ ports: ReadonlyMap<string, unknown>; dispose(): Promise<void> }>;

type TraceLoader =
  | { settings: OpenSqliteTraceSettings; loadProviders: SqliteTraceProvidersLoader; loadProvider?: never }
  | { settings: OpenSqliteTraceSettings; loadProvider: SqliteTraceProviderLoader; loadProviders?: never };

export interface SqliteTraceHandle {
  aiTrace: AiTraceSink;
  observability: ObservabilityPort;
  close(): Promise<void>;
}

async function transaction<T>(db: DatabaseSync, work: () => T | Promise<T>): Promise<T> {
  // Take the write lock before starting work so another process can wait on busy_timeout.
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = await work();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    // Some SQLite errors already roll back the transaction.
    if (db.isTransaction) {
      try { db.exec('ROLLBACK'); }
      catch (rollback) {
        // Preserve the caller's diagnostic while retaining both failures for inspection.
        const message = error instanceof AggregateError ? error.message : 'Could not roll back SQLite tracing.';
        throw new AggregateError([error, rollback], message);
      }
    }
    throw error;
  }
}

/** Open the same synchronous SQLite adapter used by the packaged trace loader. */
export const openSqliteTraceDatabase = (({ path }, { validateSchema = true } = {}) => {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Closing a writable handle can checkpoint a pending WAL and change an unsupported file.
  if (validateSchema && existsSync(`${path}-wal`)) {
    const reader = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
    try {
      checkTraceSchema(reader);
    } finally {
      reader.close();
    }
  }
  const db = new DatabaseSync(path, { timeout: 5000 });
  enableTraceWal(db, { validateSchema });
  return {
    exec: ({ sql }) => db.exec(sql),
    run: ({ sql, params = [] }) => Number(db.prepare(sql).run(...params).changes),
    query: ({ sql, params = [] }) => db.prepare(sql).all(...params),
    transaction: ({ work }) => transaction(db, work),
    close: () => { if (db.isOpen) db.close(); },
  };
}) satisfies OpenSqliteTraceDatabase;

function hasMethods(required: { provider: unknown }, methods: readonly string[]): string | undefined {
  const { provider } = required;
  return typeof provider === 'object' && provider !== null
    && methods.every(name => typeof Reflect.get(provider, name) === 'function')
    ? undefined : 'Trace provider is missing required methods.';
}

async function closeProviders(providers: readonly PluginProviderResource[]): Promise<void> {
  const failures: unknown[] = [];
  // Drain each provider before starting the next flush because both handles share the SQLite file.
  for (const provider of providers) {
    try { await provider.dispose({}); }
    catch (error) { failures.push(error); }
  }
  if (failures.length > 0) throw new AggregateError(failures, 'Could not close SQLite tracing.');
}

/** Open both ports from the integrity-checked SQLite trace plugin without a site or daemon. */
export async function openSqliteTrace(
  { settings, loadProvider, loadProviders }: TraceLoader,
  options: OpenSqliteTraceOptions = {},
): Promise<SqliteTraceHandle> {
  const required = {
    manifestPath: options.manifestPath ?? require.resolve(manifestEntry), hostSdkVersion: '1.0.0',
    id: 'sqlite_trace', settings: { ...settings },
  };
  const factoryOptions = {
    open: openSqliteTraceDatabase, exactSecrets: options.exactSecrets ?? [], failureObservability: options.failureObservability,
    onFailure: (event: SqliteTraceDiagnostic) => options.onFailure?.(event.error, event),
  };
  // Existing single-contract adapters remain usable. A batch adapter owns one plugin setup.
  if (loadProviders) {
    const host = await loadProviders({ ...required, contracts }, { factoryOptions });
    let closing: Promise<void> | undefined;
    return {
      aiTrace: host.ports.get('ai_trace') as AiTraceSink, observability: host.ports.get('observability') as ObservabilityPort,
      close: () => closing ??= host.dispose(),
    };
  }
  return openSeparateProviders(required, loadProvider, factoryOptions);
}

async function openSeparateProviders(
  required: Omit<Parameters<SqliteTraceProviderLoader>[0], 'contract'>,
  loadProvider: SqliteTraceProviderLoader,
  factoryOptions: Readonly<Record<string, unknown>>,
): Promise<SqliteTraceHandle> {
  const [aiContract, telemetryContract] = contracts;
  const ai = await loadProvider({ ...required, contract: aiContract.contract }, { factoryOptions, validate: aiContract.validate });
  let telemetry: PluginProviderResource;
  try {
    telemetry = await loadProvider({ ...required, contract: telemetryContract.contract }, {
      factoryOptions, validate: telemetryContract.validate,
    });
  } catch (error) {
    await closeProviders([ai]).catch(cleanup => { throw new AggregateError([error, cleanup], 'Could not start SQLite tracing.'); });
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    aiTrace: ai.port as AiTraceSink, observability: telemetry.port as ObservabilityPort,
    close: () => closing ??= closeProviders([ai, telemetry]),
  };
}
