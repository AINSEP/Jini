/**
 * @file The provider factories: one AI trace sink, one observability port, both over the
 * plugin's own SQLite file, plus the plugin definition registering both contracts.
 */
import type { ErrorOrigin, FatalCrashReporter, ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import { readSqliteTraceConfiguration, sqliteDurabilityOptions, SqliteTraceProviderConfigError } from './configuration.js';
import { createSqliteTraceStore } from './store.js';
import type { CrashImported } from './crash-import.js';
import { createSqliteAiTraceSink } from './ai-trace-sink.js';
import { createSqliteTraceObservabilityPort } from './observability-port.js';
import { InvalidResourceSampling, type ResourceSamplerOptions } from './resource-sampler.js';
import type { OpenSqliteTraceDatabase } from './contract.js';
import { fatalOf } from './fatal.js';

import type { SqliteTraceDiagnostic, SqliteTraceFailureObservability } from './failures.js';

export type { SqliteTraceDiagnostic, SqliteTraceFailureFields, SqliteTraceFailureKind, SqliteTraceFailureObservability } from './failures.js';
export type { ResourceSamplerOptions };
export type { TraceProcessRole } from './contract.js';

class InvalidTraceProviderOption extends TypeError {
  readonly code = 'sqlite_trace_invalid_provider_option';
}

function optionalFunction<Fn extends (...args: never[]) => unknown>({ bag, name }: { readonly bag: Readonly<Record<string, unknown>>; readonly name: string }): Fn | undefined {
  const value = bag[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'function') throw new InvalidTraceProviderOption(`${name} must be a function`);
  return value as Fn;
}

function optionalStringList({ bag, name }: { readonly bag: Readonly<Record<string, unknown>>; readonly name: string }): readonly string[] | undefined {
  const value = bag[name];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === 'string' && entry.length > 0)) {
    throw new InvalidTraceProviderOption(`${name} must be an array of non-empty strings`);
  }
  return value;
}

function optionalString({ bag, name }: { readonly bag: Readonly<Record<string, unknown>>; readonly name: string }): string | undefined {
  const value = bag[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new InvalidTraceProviderOption(`${name} must be a string`);
  return value;
}

function optionalObject<T extends object>({ bag, name }: { readonly bag: Readonly<Record<string, unknown>>; readonly name: string }): T | undefined {
  const value = bag[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidResourceSampling(name + ' must be an object');
  return value as T;
}

function optionalLaunch(optional: Readonly<Record<string, unknown>>) {
  const launch = optional.launch;
  if (launch === undefined) return {};
  if (launch === null || typeof launch !== 'object' || Array.isArray(launch)) {
    throw new InvalidTraceProviderOption('launch must be an object');
  }
  const { appVersion, windowsRoot, role } = launch as Record<string, unknown>;
  if (appVersion !== undefined && !validAppVersion(appVersion)) {
    throw new InvalidTraceProviderOption('launch.appVersion must be a non-empty version string');
  }
  if (windowsRoot !== undefined && !validWindowsRoot(windowsRoot)) {
    throw new InvalidTraceProviderOption('launch.windowsRoot must be an absolute Windows system directory');
  }
  return { launch: { appVersion, windowsRoot, ...launchRole(role) } };
}

function launchRole(role: unknown): { role?: string } {
  if (role === undefined) return {};
  if (typeof role !== 'string' || !role.trim()) {
    throw new InvalidTraceProviderOption('launch.role must be a non-empty string');
  }
  return { role };
}

function validAppVersion(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/\p{Cc}/u.test(value);
}

function validWindowsRoot(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z]:[\\/]/i.test(value) && !/[<>:"|?*\p{Cc}]/u.test(value.slice(2))
    && !value.split(/[\\/]/).includes('..');
}

function failureObservabilityOptions(optional: Readonly<Record<string, unknown>>) {
  const port = optionalObject<SqliteTraceFailureObservability>({ bag: optional, name: 'failureObservability' });
  // Omit the option for hosts using only the diagnostic callback.
  return port === undefined ? {} : { failureObservability: port };
}

function crashImportOptions(optional: Readonly<Record<string, unknown>>) {
  const onCrashImported = optionalFunction<CrashImported>({ bag: optional, name: 'onCrashImported' });
  return onCrashImported === undefined ? {} : { onCrashImported };
}

function registerImporter(optional: Readonly<Record<string, unknown>>, importer: ReturnType<typeof createSqliteTraceStore>['importTrace']) {
  const onImporter = optionalFunction<(operation: typeof importer) => void>({ bag: optional, name: 'onImporter' });
  onImporter?.(importer);
}

/** Opens the plugin's own file and returns the one store both ports write through. */
function createTraceStore(required: Readonly<Record<string, unknown>>, optional: Readonly<Record<string, unknown>> = {}) {
  const { path, app, scenario, commit, capture, errorText, retention, synchronous } = readSqliteTraceConfiguration({ settings: required });
  const open = optionalFunction<OpenSqliteTraceDatabase>({ bag: optional, name: 'open' });
  if (open === undefined) {
    throw new SqliteTraceProviderConfigError({ details: 'optional.open is missing: pass open(path) from the host driver (see README).' });
  }
  const exactSecrets = optionalStringList({ bag: optional, name: 'exactSecrets' });
  const homeDir = optionalString({ bag: optional, name: 'homeDir' });
  const onFailure = optionalFunction<(event: SqliteTraceDiagnostic) => void>({ bag: optional, name: 'onFailure' });
  const appRoot = optionalString({ bag: optional, name: 'appRoot' });
  // A loader that hands back only ports cannot carry `fatal` on the factory's result.
  const onFatalReporter = optionalFunction<(fatal: FatalCrashReporter) => void>({ bag: optional, name: 'onFatalReporter' });
  const onSignalSink = optionalFunction<(signals: ObservabilitySignalSink) => void>({ bag: optional, name: 'onSignalSink' });
  const minifiedOrigins = optionalStringList({ bag: optional, name: 'minifiedOrigins' }) as readonly ErrorOrigin[] | undefined;
  const resourceSampling = optionalObject<ResourceSamplerOptions>({ bag: optional, name: 'resourceSampling' });
  const store = createSqliteTraceStore({
    open, path, recordAiCost: required.recordAiCost === true,
    tags: { app, scenario, commit }, capture, errorText, homeDir, appRoot, minifiedOrigins, ...sqliteDurabilityOptions(synchronous), ...(retention === undefined ? {} : { retention }), ...(exactSecrets === undefined ? {} : { exactSecrets }),
  }, {
    ...failureObservabilityOptions(optional),
    ...optionalLaunch(optional),
    ...(onFailure === undefined ? {} : { onFailure }),
    ...(resourceSampling === undefined ? {} : { resourceSampling }),
    ...crashImportOptions(optional),
  });
  if (store.fatal !== undefined) onFatalReporter?.(store.fatal);
  onSignalSink?.(store.signals);
  registerImporter(optional, store.importTrace);
  return store;
}

/** `ai_trace/sqlite_trace`: every AI run, turn and tool call, as rows. */
export function createSqliteTraceProvider(required: Readonly<Record<string, unknown>>, optional: Readonly<Record<string, unknown>> = {}) {
  const store = createTraceStore(required, optional);
  return { ...fatalOf(store), port: createSqliteAiTraceSink({ store }), importTrace: store.importTrace, droppedWrites: store.droppedWrites, dispose: (_required: Record<string, never>) => store.close({}) };
}

/** `observability/sqlite_trace`: request, database, outbound, agent-run and operation spans plus errors. */
export function createSqliteObservabilityProvider(required: Readonly<Record<string, unknown>>, optional: Readonly<Record<string, unknown>> = {}) {
  const now = optionalFunction<() => number>({ bag: optional, name: 'now' });
  const mintId = optionalFunction<(required: { readonly bytes: number }) => string>({ bag: optional, name: 'mintId' });
  // Only the AI sink receives run and turn boundaries, so sampling here would emit idle rows.
  if (optional.resourceSampling !== undefined) {
    throw new InvalidResourceSampling('resourceSampling belongs on the ai_trace/sqlite_trace provider');
  }
  const { recordDbQueries, repeatedQueryThreshold } = readSqliteTraceConfiguration({ settings: required });
  const store = createTraceStore(required, optional);
  try {
    return {
      ...fatalOf(store),
      port: createSqliteTraceObservabilityPort({ store }, {
        ...(now === undefined ? {} : { now }), ...(mintId === undefined ? {} : { mintId }), recordDbQueries, repeatedQueryThreshold,
        recordOutboundFailureText: required.recordOutboundFailureText === true,
      }),
      importTrace: store.importTrace,
      droppedWrites: store.droppedWrites,
      dispose: (_required: Record<string, never>) => store.close({}),
    };
  } catch (error) {
    // Construction failed before the caller could receive a dispose function.
    void store.close({});
    throw error;
  }
}

export default {
  definition: {
    setup(sdk: Pick<PluginSdk, 'providers'>): void {
      sdk.providers.register({ contract: 'ai_trace', id: 'sqlite_trace', contractVersion: 1, factory: createSqliteTraceProvider });
      sdk.providers.register({ contract: 'observability', id: 'sqlite_trace', contractVersion: 1, factory: createSqliteObservabilityProvider });
    },
  },
};
