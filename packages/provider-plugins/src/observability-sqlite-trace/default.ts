import type { ObservabilityBaselineWriter, VersionBaselineRequest } from '@jini-ai/core/contracts/observability-module';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { noopAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import {
  createNoopObservabilityPort, SLOW_WORK_MS, type LocalTraceOpenOptions, type ObservabilityAdapter, type ProductAnalyticsPort,
  type TraceClearRequest, type TraceClearResult, type TraceTimingsReader,
} from '@jini-ai/core/contracts/observability';
import type {
  ErrorOrigin, FatalCrashReporter, ImportedCrash, JobStuckLimits, ObservabilityProcessRole, ObservabilityReader, ObservabilitySignalSink,
} from '@jini-ai/core/contracts/observability-module';
import { createConsoleLogger, errorMessageOf } from '@jini-ai/core/primitives';
import { createSqliteAiTraceSink } from './ai-trace-sink.js';
import { defaultTraceRetention, readSqliteTraceConfiguration, sqliteDurabilityOptions, type SqliteTraceSettings } from './configuration.js';
import type { OpenSqliteTraceDatabase } from './contract.js';
import type { TraceErrorText } from '@jini-ai/core/errors/group';
import { fatalOf } from './fatal.js';
import { failureRecordingSettings } from './failure-recording-setting.js';
import type { LaunchOptions } from './launch.js';
import { adaptTraceDriver, checkPendingWal, enableTraceWal } from './node-database.js';
import { createSqliteTraceObservabilityPort } from './observability-port.js';
import { maskErrorText } from './redaction.js';
import { createSqliteTraceStore } from './store.js';
import { createTraceObservabilityReader, type TraceObservabilitySource } from './observability-reader.js';
import type { OpenTraceReadConnection } from './timings.js';

type BetterSqliteConnection = Omit<Parameters<typeof adaptTraceDriver>[0], 'inTransaction' | 'prepare'> & {
  readonly inTransaction: boolean;
  prepare(sql: string): ReturnType<Parameters<typeof adaptTraceDriver>[0]['prepare']> & {
    get(): { user_version?: unknown } | undefined;
  };
};
type BetterSqlite = new (path: string, options: { timeout: number; readonly?: boolean }) => BetterSqliteConnection;
const require = createRequire(import.meta.url);

/** The writer's opener and the read-only one. Both come from one SQLite library: a second one on the
 * same file in one process can corrupt it. */
interface TraceDriver { open: OpenSqliteTraceDatabase; openReader: OpenTraceReadConnection }

/** A host's own SQLite library, given whole or left out for better-sqlite3. `open` means what it means
 * on the plugin factories; `openReader` is what `createTraceTimingsReader` takes as `open`. */
type HostDriverOptions = TraceDriver | { open?: undefined; openReader?: undefined };

/** The newer options are redeclared so the type also holds with an older `@jini-ai/core` peer. */
interface TraceSettingsOptions extends Omit<LocalTraceOpenOptions, 'retention'> {
  retention?: LocalTraceOpenOptions['retention'] | false;
  onFailure?: (failure: { error: Error }) => void;
  scenario?: string;
  commit?: string;
  capture?: 'full' | 'metadata';
  /** `'failed'` keeps only failed database queries; a number also keeps those slower than that many
   * milliseconds. Request spans count every query either way. @default 'all' */
  recordDbQueries?: 'all' | 'failed' | 'every' | number;
  repeatedQueryThreshold?: number;
  /** Keep redacted outbound exception messages if the error-text policy allows them. */
  recordOutboundFailureText?: boolean | undefined;
  /** What a saved error keeps, whatever `capture` is. Absent is `'redacted'`: the masked message and
   * stack. `'type'` keeps no message text, even in a `full` capture. */
  errorText?: TraceErrorText | undefined;
  /** Secrets the application holds, masked in every stored string. */
  exactSecrets?: readonly string[] | undefined;
  /** The user's home folder, hidden in stored error messages and stacks. */
  homeDir?: string | undefined;
  /** The application's own folder. A saved crash keeps code locations relative to it, and only file
   * names for code outside it. */
  appRoot?: string | undefined;
  /** The application's own version, kept on the launch record.
   * Given, this process start is recorded as a launch. */
  appVersion?: string | undefined;
  /** What this process is, e.g. `daemon`, kept on its launch record. A later start reports a launch that
   * ended unexpectedly under this role, unless a crash was already saved for it. */
  processRole?: ObservabilityProcessRole | undefined;
  /** Origins whose code is minified with no source map; their errors are grouped by operation. */
  minifiedOrigins?: readonly ErrorOrigin[] | undefined;
  /** How long a job may wait, or run, before the reads call it stuck. @default 15 minutes */
  jobStuckLimits?: JobStuckLimits | undefined;
  /** The folder Windows is installed in, `SystemRoot` in its environment; used to read the computer's model.
   * @default 'C:\\Windows' */
  windowsRoot?: string | undefined;
  /** Told once for each crash of an earlier launch as it is imported, with its masked message and stack
   * where the app saves error text. */
  onCrashImported?: ((crash: ImportedCrash) => void) | undefined;
}

export type DefaultSqliteTraceOptions = TraceSettingsOptions & HostDriverOptions;

/** For callers the types do not stop, such as plain JavaScript. */
class IncompleteTraceDriverError extends TypeError {
  readonly code = 'sqlite_trace_driver_incomplete' as const;
  constructor(readonly missing: keyof TraceDriver) {
    super(incompleteDriverText(missing));
  }
}

/** Built from the option's name alone, so it can be logged: it holds nothing from a caught value. */
function incompleteDriverText(missing: keyof TraceDriver): string {
  return `SQLite trace needs open and openReader from one SQLite library, but ${missing} is missing. Give both, or neither to use better-sqlite3 (code sqlite_trace_driver_incomplete).`;
}

/** better-sqlite3 for both connections; throws when it cannot run here. */
function betterSqliteDriver(): TraceDriver {
  const Database = require('better-sqlite3') as BetterSqlite;
  // Loading the module alone won't detect a missing or incompatible native binary.
  new Database(':memory:', { timeout: 5000 }).close();
  return {
    open: ({ path: tracePath }) => {
      checkPendingWal({ path: tracePath, openReader: () => new Database(tracePath, { readonly: true, timeout: 5000 }) });
      const db = new Database(tracePath, { timeout: 5000 });
      enableTraceWal(db);
      return adaptTraceDriver({
        exec: sql => db.exec(sql),
        prepare: sql => db.prepare(sql),
        inTransaction: () => db.inTransaction,
        close: () => db.close(),
      }, tracePath === ':memory:' ? {} : { indexWorker: { path: resolve(tracePath), resolveDriver: () => require.resolve('better-sqlite3') } });
    },
    // The writer's own library: another one closing the file would drop the writer's locks.
    openReader: ({ path: tracePath }) => new Database(tracePath, { readonly: true, timeout: 5000 }),
  };
}

/** The host's pair, checked as better-sqlite3 is: open a database held only in memory and close it.
 * An opener that throws is reported now; one that rejects is left to the store, which reports the real
 * open. */
function hostDriver({ open, openReader }: DefaultSqliteTraceOptions): TraceDriver {
  if (open === undefined) throw new IncompleteTraceDriverError('open');
  if (openReader === undefined) throw new IncompleteTraceDriverError('openReader');
  const opening = open({ path: ':memory:' });
  void Promise.resolve(opening).then(db => db.close({})).catch(() => {});
  return { open, openReader };
}

/** What the console says and what `onFailure` receives. Only better-sqlite3 has an install to fix. */
function driverFailure(cause: unknown, ownLibrary: boolean): { detail: string; error: Error } {
  if (cause instanceof IncompleteTraceDriverError) return { detail: incompleteDriverText(cause.missing), error: cause };
  const detail = ownLibrary
    ? 'The host SQLite opener failed; check the library behind its open option.'
    : 'Install better-sqlite3 and check that its native binary matches this Node runtime.';
  return { detail, error: new Error(`OBSERVABILITY_SQLITE_UNAVAILABLE: ${detail}`, { cause }) };
}

/** The host's library, or better-sqlite3 when it gave none; `undefined` once the failure is reported. */
function loadDriver(
  options: DefaultSqliteTraceOptions,
  { warn, report }: { warn: (detail: string) => void; report: (error: Error) => void },
): TraceDriver | undefined {
  const ownLibrary = options.open !== undefined || options.openReader !== undefined;
  try {
    return ownLibrary ? hostDriver(options) : betterSqliteDriver();
  } catch (cause) {
    const { detail, error } = driverFailure(cause, ownLibrary);
    warn(detail);
    report(error);
    return;
  }
}

/** Open the optional driver and compose both local trace ports over one store. */
export function openDefaultLocalTrace(
  required: { appName: string; dataDir?: string },
  options: DefaultSqliteTraceOptions = {},
) {
  const { appVersion, windowsRoot, processRole: role } = options;
  return openLocalTrace(required, options, appVersion === undefined ? undefined : { appVersion, windowsRoot, role });
}

/** An option the host left out stays out, so the store keeps its own behaviour. */
function errorOptions({ errorText, exactSecrets, homeDir, appRoot, minifiedOrigins }: DefaultSqliteTraceOptions, settings: SqliteTraceSettings) {
  return {
    homeDir, appRoot, minifiedOrigins,
    ...(exactSecrets === undefined ? {} : { exactSecrets }),
    ...(errorText === undefined ? {} : { errorText: settings.errorText }),
  };
}

function productPort(store: { productAnalytics: ProductAnalyticsPort }, enabled: boolean | undefined) {
  // The low-level store always has a writer. Hosts see its port only when they enable recording.
  return enabled === true ? { productAnalytics: store.productAnalytics } : {};
}

function localTraceTimings({ settings, options, driver, store }: {
  settings: SqliteTraceSettings; options: DefaultSqliteTraceOptions; driver: TraceDriver;
  store: ReturnType<typeof createSqliteTraceStore>;
}) {
  const source: TraceObservabilitySource = {
    stuck: options.jobStuckLimits,
    productApp: settings.app,
    showAiCost: options.recordAiCost === true,
    productRecording: options.localProductAnalytics === true,
    path: settings.path,
    open: driver.openReader,
    beforeRead: () => store.flush({}),
  };
  return {
    ...createTraceObservabilityReader(source),
    saveVersionBaseline: (request: VersionBaselineRequest) => store.saveVersionBaseline(source, request),
  };
}

/** The host's options as checked trace settings, with the file path and retention limits filled in. */
function traceSettings({ appName, dataDir }: { appName: string; dataDir: string | undefined }, options: DefaultSqliteTraceOptions) {
  const { path, retention, scenario, commit, capture, recordDbQueries, errorText } = options;
  return readSqliteTraceConfiguration({ settings: {
    // Desktop and standalone servers use the same per-user root when the host omits its own.
    path: path ?? join(dataDir ?? join(homedir(), '.jini', 'observability'), 'traces', `${encodeURIComponent(appName)}.sqlite`),
    app: appName, scenario, commit, capture, recordDbQueries, errorText,
    repeatedQueryThreshold: options.repeatedQueryThreshold, synchronous: options.synchronous,
    ...(retention === false ? {} : { ...defaultTraceRetention, ...retention }),
  } });
}

function openLocalTrace(
  { appName, dataDir }: { appName: string; dataDir?: string },
  options: DefaultSqliteTraceOptions,
  launch?: Pick<LaunchOptions, 'appVersion' | 'windowsRoot' | 'role'>,
) {
  const { retention, onFailure } = options;
  // The host's reporter gets every failure; neither a throw nor a rejection from it may escape.
  const report = (error: Error) => {
    void new Promise(resolve => resolve(onFailure?.({ error }))).catch(() => {});
  };
  let warned = false;
  const warn = (detail: string) => {
    // Several writes can encounter the same storage problem. Report it once per helper.
    if (warned) return;
    warned = true;
    try { createConsoleLogger({ prefix: '' }).warn({ message: `OBSERVABILITY_SQLITE_UNAVAILABLE: ${detail}` }); }
    catch { /* Logging must never fail application startup. */ }
  };
  const driver = loadDriver(options, { warn, report });
  if (driver === undefined) return;
  try {
    // Validate overrides before retention can delete rows in an existing trace file.
    const settings = traceSettings({ appName, dataDir }, options);
    const store = createSqliteTraceStore({
      path: settings.path,
      capture: settings.capture,
      recordAiCost: options.recordAiCost,
      ...sqliteDurabilityOptions(settings.synchronous),
      ...errorOptions(options, settings),
      tags: { app: settings.app, scenario: settings.scenario, commit: settings.commit },
      ...(retention === false ? {} : { retention: settings.retention ?? defaultTraceRetention }),
      open: (required, optional) => {
        mkdirSync(dirname(required.path), { recursive: true, mode: 0o700 });
        return driver.open(required, optional);
      },
    }, { onFailure: ({ error }) => {
      // Store failures carry safe text: the operation and SQLite result code, no SQL or driver message.
      if (!(error instanceof Error)) return;
      // Other failures can carry diagnostic text too. Mask it before writing the warning.
      const message = maskErrorText({
        text: errorMessageOf({ error }), secrets: options.exactSecrets ?? [], homeDir: options.homeDir,
      });
      warn(message);
      report(error);
    }, ...(launch === undefined ? {} : { launch }), onCrashImported: options.onCrashImported });
    return {
      errorText: store.errorText,
      // For a crash handler; see `FatalCrashReporter`.
      ...fatalOf(store),
      timings: localTraceTimings({ settings, options, driver, store }),
      ...productPort(store, options.localProductAnalytics),
      signals: store.signals,
      recordingStats: store.recordingStats,
      droppedWrites: () => store.droppedWrites({}),
      storedLosses: () => store.storedLosses({}),
      open: store.open,
      opened: store.opened,
      observability: createSqliteTraceObservabilityPort({ store }, {
        recordDbQueries: settings.recordDbQueries, repeatedQueryThreshold: settings.repeatedQueryThreshold,
        recordOutboundFailureText: options.recordOutboundFailureText === true,
      }),
      aiTraceSink: createSqliteAiTraceSink({ store }),
      recordAiFailure: store.recordAiFailure,
      importTrace: (request: { path: string }) => store.importTrace(request, driver.openReader),
      clear: (request: TraceClearRequest) => store.clear(request),
      close: () => store.close({}),
    };
  } catch (error) {
    // Storage configuration can fail before the lazy database open; its text names the bad setting.
    const detail = error instanceof Error ? error.message : 'Unable to configure trace storage.';
    warn(detail);
    report(error instanceof Error ? error : new Error(detail));
    return;
  }
}

/** A host's trace settings. There is no `retention: false`: this file always has age and size limits. */
export type AppTraceOptions = Omit<TraceSettingsOptions, 'retention'> & HostDriverOptions & {
  retention?: Exclude<TraceSettingsOptions['retention'], false>;
  /** Turns tracing on or off regardless of `development`; a production build opts in with `true`. */
  enabled?: boolean;
};

/** Both ports are always usable: when tracing is off or the file cannot be used they record nothing. */
export interface AppTrace extends ObservabilityAdapter {
  importTrace?(request: { path: string }): Promise<{ inserted: number }>;
  aiTraceSink: AiTraceSink;
  productAnalytics?: ProductAnalyticsPort | undefined;
  /** Empties the trace file, or what is from before a time, and returns the space. The current launch
   * stays recorded. A trace that is off removes nothing; a file that cannot be written rejects. */
  clear(request?: TraceClearRequest): Promise<TraceClearResult>;
  /** Reads this trace through the writer's own SQLite library; use it rather than a second reader
   * over the file. A trace that is off reads as empty, with `recording: false` on reports. */
  timings: Required<TraceTimingsReader> & ObservabilityReader & Partial<ObservabilityBaselineWriter>;
  /** Records jobs, start-up steps, freezes, page paints, samples and run timing. Absent when the
   * trace is off. */
  signals?: ObservabilitySignalSink;
  /** Saves one crash before returning, for a crash handler. Absent when the trace is off. */
  fatal?: FatalCrashReporter;
}

/** A trace that is off holds nothing. */
function emptyTimings(): Required<Omit<ObservabilityReader, 'readVersionComparison' | 'readTestRun'>> {
  const none = async () => ({ rows: [], truncated: false, recording: false });
  return {
    readAiRuns: none, readAiTotals: none, readErrorGroups: none, readErrorOccurrences: none, readCrashes: none, readResourceSamples: none,
    readResourceSeries: none, readProcessMemory: none, readFreezes: none, readWarnings: none, readJobs: none, readStartupSteps: none, readPagePaints: none,
    readPagePaintTotals: none, readProductUsage: none, readVersions: none,
    readError: async () => ({ row: null, recording: false }),
    readJobTotals: async () => ({
      queued: 0, running: 0, stuck: null, oldestQueuedAt: null,
      succeeded: 0, failed: 0, canceled: 0, interrupted: 0, truncated: false, recording: false,
    }),
    readTraceSpans: async () => ({ spans: [], truncated: false }),
    readLaunches: async () => ({ launches: [], truncated: false, recording: false }),
    readTimings: async () => ({ rows: [], truncated: false, recording: false }),
    readSlowest: async () => [],
    readExamples: async () => [],
  };
}

function appTraceOf(trace: ReturnType<typeof openDefaultLocalTrace>): AppTrace & Required<Pick<AppTrace, "importTrace">> {
  if (!trace) {
    return {
      port: createNoopObservabilityPort({}), aiTraceSink: noopAiTraceSink,
      importTrace: async () => { throw new Error("Trace recording is disabled."); },
      clear: async () => ({ removed: 0 }), dispose: async () => {}, timings: emptyTimings(),
    };
  }
  return {
    port: trace.observability,
    aiTraceSink: trace.aiTraceSink,
    importTrace: trace.importTrace,
    clear: (request = {}) => trace.clear(request),
    timings: trace.timings,
    productAnalytics: trace.productAnalytics,
    signals: trace.signals,
    ...fatalOf(trace),
    // The port contract: dispose never throws. The store has already reported its own failures.
    dispose: async () => { try { await trace.close(); } catch { /* shutdown must go on */ } },
  };
}

/** A host's own trace file keeps more history than `openDefaultLocalTrace`, so builds can be compared. */
const APP_TRACE_RETENTION = { maxAgeMs: 60 * 24 * 60 * 60 * 1_000, maxBytes: 250 * 1_048_576 };

/** Field by field, so an explicit `undefined` or a single given limit keeps the other default. */
function appTraceRetention(retention: AppTraceOptions['retention']) {
  return {
    ...(retention?.strictOldestFirst ? { strictOldestFirst: true } : {}),
    ...(retention?.tableLimits && { tableLimits: retention.tableLimits }),
    maxAgeMs: retention?.maxAgeMs ?? APP_TRACE_RETENTION.maxAgeMs,
    maxBytes: retention?.maxBytes ?? APP_TRACE_RETENTION.maxBytes,
  };
}

/**
 * The one call a host makes for its own trace file, `<dataDir>/traces/<appName>.sqlite`: on in
 * development, off otherwise unless `enabled` is true. It defaults to `metadata`
 * capture. Rows are kept for 60 days and up to 250 MiB, oldest dropped first. Database queries of
 * 50 ms or less are only counted on their request span. Each process
 * start is recorded as a launch, and disposing records its clean stop. It never throws: an unusable
 * file or driver warns once and the app carries on.
 */
export function openAppTrace(
  required: { appName: string; dataDir?: string; development: boolean },
  { enabled = required.development, appVersion, windowsRoot, processRole: role, ...options }: AppTraceOptions = {},
): AppTrace & Required<Pick<AppTrace, "importTrace">> {
  if (!enabled) {
    if (required.development || !process.versions.electron) return appTraceOf(undefined);
    const dataDir = required.dataDir ?? join(homedir(), '.jini', 'observability');
    const failures = openAppFailureRecord({ appName: required.appName, dataDir }, options);
    const off = appTraceOf(undefined);
    return {
      ...off, port: failures.port, aiTraceSink: failures.aiTraceSink, dispose: failures.dispose,
      timings: { ...off.timings, readError: failures.timings.readError, readErrorGroups: failures.timings.readErrorGroups,
        readErrorOccurrences: failures.timings.readErrorOccurrences },
    };
  }
  return appTraceOf(openLocalTrace(required, {
    ...options,
    // `??` rather than a spread order: an explicit `undefined` must not widen what is captured.
    capture: options.capture ?? 'metadata',
    recordDbQueries: options.recordDbQueries ?? SLOW_WORK_MS,
    retention: appTraceRetention(options.retention),
  }, { appVersion, windowsRoot, role }));
}

export type AppFailureRecordOptions = Pick<TraceSettingsOptions, 'errorText' | 'exactSecrets' | 'homeDir' | 'appRoot' | 'onFailure'>
  & HostDriverOptions;

/** Failure records exist to explain recent problems, so they age out sooner than an app trace. */
const FAILURE_RECORD_RETENTION = { maxAgeMs: 30 * 24 * 60 * 60 * 1_000, maxBytes: 250 * 1_048_576 };

/** Set up local error reporting without saving performance spans, prompts or successful runs.
 * A separate file keeps full tracing opt-in and avoids reading old full traces as failure records. */
export function openAppFailureRecord(
  required: { appName: string; dataDir: string },
  options: AppFailureRecordOptions = {},
) {
  const path = join(required.dataDir, 'failure-records', `${encodeURIComponent(required.appName)}.sqlite`);
  const settings = failureRecordingSettings({ path: `${path}.disabled` });
  const trace = openDefaultLocalTrace(required, {
    ...options, path, capture: 'metadata', errorText: options.errorText ?? 'redacted',
    homeDir: options.homeDir ?? homedir(),
    retention: FAILURE_RECORD_RETENTION,
  });
  const noop = createNoopObservabilityPort({});
  const isEnabled = () => {
    // Admission must fail closed if the machine cannot read the preference.
    try { return settings.read().enabled; } catch { return false; }
  };
  if (trace && (existsSync(path) || isEnabled())) {
    // Retention runs even when there is no new failure or an existing record is switched off.
    void trace.open().catch(() => { /* The store reports its own open failures. */ });
  }
  return {
    settings,
    port: {
      ...noop,
      reportError: (report: Parameters<typeof noop.reportError>[0]) => {
        if (!trace || report.context.level === 'warning' || !isEnabled()) return false;
        return trace.observability.reportError(report);
      },
    },
    aiTraceSink: {
      capture: 'metadata',
      keepsErrorText: options.errorText !== 'type',
      record(event) {
        if (event.kind === 'run_finished' && event.outcome === 'failed' && isEnabled()) trace?.recordAiFailure(event);
      },
      flush: () => trace?.aiTraceSink.flush?.() ?? Promise.resolve(),
    } satisfies AiTraceSink,
    timings: trace?.timings ?? emptyTimings(),
    dispose: appTraceOf(trace).dispose,
  };
}

// Keep the optional driver behind the host's existing provider boundary.
openDefaultLocalTrace.openFailureRecord = openAppFailureRecord;
