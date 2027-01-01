import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type {
  ErrorOrigin, FatalCrashReporter, ImportedCrash, ObservabilitySignalSink,
} from '@jini-ai/core/contracts/observability-module';
import type { ObservabilityPort, TraceSqliteSynchronous } from '@jini-ai/core/contracts/observability';
import type { PluginProviderResource } from '@jini-ai/core/contracts/plugin-sdk';
import { adaptTraceDriver, checkPendingWal, enableTraceWal } from './node-database.js';
import type { OpenSqliteTraceDatabase } from './contract.js';
import type { SqliteTraceDiagnostic, SqliteTraceFailureObservability } from './failures.js';
import type { LaunchOptions } from './launch.js';
import type { OpenTraceReadConnection } from './timings.js';

export type { SqliteTraceDiagnostic, SqliteTraceFailureFields, SqliteTraceFailureKind, SqliteTraceFailureObservability } from './failures.js';
export { createSqliteStorageProbe, sqliteUsedBytes } from './used-bytes.js';

const require = createRequire(import.meta.url);
const manifestEntry = '@jini-ai/provider-plugins/observability-sqlite-trace';

export interface OpenSqliteTraceSettings {
  path: string;
  app?: string;
  scenario?: string;
  commit?: string;
  capture?: 'off' | 'metadata' | 'full';
  errorText?: 'type' | 'redacted';
  /** Database queries to record: all (default), failed, or failed and slower than this many ms. */
  recordDbQueries?: 'all' | 'failed' | 'every' | number;
  /** Store known model turn and run costs in US dollars. Off by default. */
  recordAiCost?: boolean;
  repeatedQueryThreshold?: number;
  strictOldestFirst?: boolean;
  maxAgeMs?: number;
  maxBytes?: number;
  tableLimits?: Readonly<Record<string, { maxAgeMs?: number; maxBytes?: number }>>;
  /** SQLite commit durability. The bundled driver defaults to normal. */
  synchronous?: TraceSqliteSynchronous;
}

export interface OpenSqliteTraceOptions {
  /** A trusted provider artifact. Defaults to the manifest shipped with this package. */
  manifestPath?: string;
  exactSecrets?: readonly string[];
  onFailure?(error: unknown, event: SqliteTraceDiagnostic): void;
  failureObservability?: SqliteTraceFailureObservability;
  /** Records this process start as a launch and stamps each new row with it. */
  launch?: Pick<LaunchOptions, 'appVersion' | 'windowsRoot' | 'role'> | undefined;
  /** The user's home folder, hidden in stored error messages and stacks. */
  homeDir?: string | undefined;
  /** The application's own folder. A saved crash keeps code locations relative to it. */
  appRoot?: string | undefined;
  /** Origins whose code is minified with no source map; their errors are grouped by operation. */
  minifiedOrigins?: readonly ErrorOrigin[] | undefined;
  /** Told once for each crash of an earlier launch as it is imported. */
  onCrashImported?: ((crash: ImportedCrash) => void) | undefined;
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
  importTrace?(request: { path: string }): Promise<{ inserted: number }>;
  aiTrace: AiTraceSink;
  observability: ObservabilityPort;
  /** For a crash handler; see `FatalCrashReporter`. Absent for a trace held only in memory. */
  fatal?: FatalCrashReporter;
  /** Records jobs, start-up steps, freezes, page paints, samples and run timing. Absent when the
   * loaded plugin is older than the signals. */
  signals?: ObservabilitySignalSink;
  close(): Promise<void>;
}

/** The read-only counterpart of `openSqliteTraceDatabase`: what a host gives as `openReader`, or as
 * `open` on `createTraceTimingsReader`. */
export const openSqliteTraceReadConnection = (({ path }) => {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
  return new DatabaseSync(path, { readOnly: true, timeout: 5000 });
}) satisfies OpenTraceReadConnection;

/** Open the same synchronous SQLite adapter used by the packaged trace loader. */
export const openSqliteTraceDatabase = (({ path }, { validateSchema = true } = {}) => {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  checkPendingWal({ path, openReader: () => openSqliteTraceReadConnection({ path }) }, { validateSchema });
  const db = new DatabaseSync(path, { timeout: 5000 });
  enableTraceWal(db, { validateSchema });
  return adaptTraceDriver({
    exec: sql => db.exec(sql),
    prepare: sql => db.prepare(sql),
    inTransaction: () => db.isTransaction,
    close: () => { if (db.isOpen) db.close(); },
  }, path === ':memory:' ? {} : { indexWorker: { path: resolve(path), resolveDriver: () => 'node:sqlite' } });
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
  let fatal: FatalCrashReporter | undefined;
  let signals: ObservabilitySignalSink | undefined;
  let importTrace: SqliteTraceHandle['importTrace'];
  const factoryOptions = {
    onImporter: (operation: NonNullable<SqliteTraceHandle['importTrace']>) => { importTrace ??= operation; },
    open: openSqliteTraceDatabase, exactSecrets: options.exactSecrets ?? [], failureObservability: options.failureObservability,
    onFailure: (event: SqliteTraceDiagnostic) => options.onFailure?.(event.error, event),
    // Both ports write one file, so either reporter will do.
    onFatalReporter: (reporter: FatalCrashReporter) => { fatal ??= reporter; },
    onSignalSink: (sink: ObservabilitySignalSink) => { signals ??= sink; },
    ...storeOptions(options),
  };
  // Existing single-contract adapters remain usable. A batch adapter owns one plugin setup.
  const handle = loadProviders
    ? await openBatchProviders(required, loadProviders, factoryOptions)
    : await openSeparateProviders(required, loadProvider, factoryOptions);
  return { ...handle, ...(importTrace ? { importTrace } : {}), ...(fatal === undefined ? {} : { fatal }), ...(signals === undefined ? {} : { signals }) };
}

/** An option the host left out stays out, so the factories keep their own behaviour. */
function storeOptions({ launch, homeDir, appRoot, minifiedOrigins, onCrashImported }: OpenSqliteTraceOptions) {
  return {
    ...(onCrashImported === undefined ? {} : { onCrashImported }),
    ...(minifiedOrigins === undefined ? {} : { minifiedOrigins }),
    ...(launch === undefined ? {} : { launch }),
    ...(homeDir === undefined ? {} : { homeDir }),
    ...(appRoot === undefined ? {} : { appRoot }),
  };
}

async function openBatchProviders(
  required: Omit<Parameters<SqliteTraceProviderLoader>[0], 'contract'>,
  loadProviders: SqliteTraceProvidersLoader,
  factoryOptions: Readonly<Record<string, unknown>>,
): Promise<SqliteTraceHandle> {
  const host = await loadProviders({ ...required, contracts }, { factoryOptions });
  let closing: Promise<void> | undefined;
  return {
    aiTrace: host.ports.get('ai_trace') as AiTraceSink, observability: host.ports.get('observability') as ObservabilityPort,
    close: () => closing ??= host.dispose(),
  };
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
