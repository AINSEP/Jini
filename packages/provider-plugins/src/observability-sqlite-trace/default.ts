import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { noopAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import {
  createNoopObservabilityPort, type LocalTraceOpenOptions, type ObservabilityAdapter,
  type TraceClearRequest, type TraceClearResult, type TraceTimingsReader,
} from '@jini-ai/core/contracts/observability';
import type {
  ErrorOrigin, FatalCrashReporter, JobStuckLimits, ObservabilityReader, ObservabilitySignalSink,
} from '@jini-ai/core/contracts/observability-module';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { createSqliteAiTraceSink } from './ai-trace-sink.js';
import { defaultTraceRetention, readSqliteTraceConfiguration, type SqliteTraceSettings } from './configuration.js';
import type { TraceErrorText } from './error-evidence.js';
import { fatalOf } from './fatal.js';
import type { LaunchOptions } from './launch.js';
import { adaptTraceDriver, checkPendingWal, enableTraceWal } from './node-database.js';
import { createSqliteTraceObservabilityPort } from './observability-port.js';
import { createSqliteTraceStore } from './store.js';
import { createTraceObservabilityReader } from './observability-reader.js';

type BetterSqliteConnection = Omit<Parameters<typeof adaptTraceDriver>[0], 'inTransaction' | 'prepare'> & {
  readonly inTransaction: boolean;
  prepare(sql: string): ReturnType<Parameters<typeof adaptTraceDriver>[0]['prepare']> & {
    get(): { user_version?: unknown } | undefined;
  };
};
type BetterSqlite = new (path: string, options: { timeout: number; readonly?: boolean }) => BetterSqliteConnection;
const require = createRequire(import.meta.url);

/** The newer options are redeclared so the type also holds with an older `@jini-ai/core` peer. */
export interface DefaultSqliteTraceOptions extends Omit<LocalTraceOpenOptions, 'retention'> {
  retention?: LocalTraceOpenOptions['retention'] | false;
  onFailure?: (failure: { error: Error }) => void;
  scenario?: string;
  commit?: string;
  capture?: 'full' | 'metadata';
  /** `'failed'` keeps only failed database queries; a number also keeps those slower than that many
   * milliseconds. Request spans count every query either way. @default 'all' */
  recordDbQueries?: 'all' | 'failed' | number;
  /** What a saved error keeps. Absent follows `capture`; given, it wins, so `'type'` keeps no message
   * text even in a `full` capture. */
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
  /** Origins whose code is minified with no source map; their errors are grouped by operation. */
  minifiedOrigins?: readonly ErrorOrigin[] | undefined;
  /** How long a job may wait, or run, before the reads call it stuck. @default 15 minutes */
  jobStuckLimits?: JobStuckLimits | undefined;
  /** The folder Windows is installed in, `SystemRoot` in its environment; used to read the computer's model.
   * @default 'C:\\Windows' */
  windowsRoot?: string | undefined;
}

/** Open the optional driver and compose both local trace ports over one store. */
export function openDefaultLocalTrace(
  required: { appName: string; dataDir: string },
  options: DefaultSqliteTraceOptions = {},
) {
  const { appVersion, windowsRoot } = options;
  return openLocalTrace(required, options, appVersion === undefined ? undefined : { appVersion, windowsRoot });
}

/** An option the host left out stays out, so the store keeps its own behaviour. */
function errorOptions({ errorText, exactSecrets, homeDir, appRoot, minifiedOrigins }: DefaultSqliteTraceOptions, settings: SqliteTraceSettings) {
  return {
    homeDir, appRoot, minifiedOrigins,
    ...(exactSecrets === undefined ? {} : { exactSecrets }),
    ...(errorText === undefined ? {} : { errorText: settings.errorText }),
  };
}

function openLocalTrace(
  { appName, dataDir }: { appName: string; dataDir: string },
  options: DefaultSqliteTraceOptions,
  launch?: Pick<LaunchOptions, 'appVersion' | 'windowsRoot'>,
) {
  const { path, retention, scenario, commit, onFailure, capture, recordDbQueries, errorText } = options;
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
  let Database: BetterSqlite;
  try {
    Database = require('better-sqlite3') as BetterSqlite;
    // Loading the module alone won't detect a missing or incompatible native binary.
    new Database(':memory:', { timeout: 5000 }).close();
  } catch (cause) {
    const detail = 'Install better-sqlite3 and check that its native binary matches this Node runtime.';
    warn(detail);
    report(new Error(`OBSERVABILITY_SQLITE_UNAVAILABLE: ${detail}`, { cause }));
    return;
  }
  try {
    // Validate overrides before retention can delete rows in an existing trace file.
    const settings = readSqliteTraceConfiguration({ settings: {
      path: path ?? join(dataDir, 'traces', `${encodeURIComponent(appName)}.sqlite`),
      app: appName, scenario, commit, capture, recordDbQueries, errorText,
      ...(retention === false ? {} : { ...defaultTraceRetention, ...retention }),
    } });
    const store = createSqliteTraceStore({
      path: settings.path,
      capture: settings.capture,
      ...errorOptions(options, settings),
      tags: { app: settings.app, scenario: settings.scenario, commit: settings.commit },
      ...(retention === false ? {} : { retention: settings.retention ?? defaultTraceRetention }),
      open: ({ path: tracePath }) => {
        mkdirSync(dirname(tracePath), { recursive: true, mode: 0o700 });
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
    }, { onFailure: ({ error }) => {
      // Store failures carry safe text: the operation and SQLite result code, no SQL or driver message.
      if (!(error instanceof Error)) return;
      const { message } = error;
      warn(message);
      report(error);
    }, ...(launch === undefined ? {} : { launch }) });
    const timings = createTraceObservabilityReader({
      stuck: options.jobStuckLimits,
      path: settings.path,
      // The writer's own library: another one closing the file would drop the writer's locks.
      open: ({ path: tracePath }) => new Database(tracePath, { readonly: true, timeout: 5000 }),
      beforeRead: () => store.flush({}),
    });
    return {
      errorText: store.errorText,
      // For a crash handler; see `FatalCrashReporter`.
      ...fatalOf(store),
      timings,
      signals: store.signals,
      observability: createSqliteTraceObservabilityPort({ store }, { recordDbQueries: settings.recordDbQueries }),
      aiTraceSink: createSqliteAiTraceSink({ store }),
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
export interface AppTraceOptions extends Omit<DefaultSqliteTraceOptions, 'retention'> {
  retention?: Exclude<DefaultSqliteTraceOptions['retention'], false>;
  /** Turns tracing on or off regardless of `development`; a production build opts in with `true`. */
  enabled?: boolean;
}

/** Both ports are always usable: when tracing is off or the file cannot be used they record nothing. */
export interface AppTrace extends ObservabilityAdapter {
  aiTraceSink: AiTraceSink;
  /** Empties the trace file, or what is from before a time, and returns the space. The current launch
   * stays recorded. A trace that is off removes nothing; a file that cannot be written rejects. */
  clear(request?: TraceClearRequest): Promise<TraceClearResult>;
  /** Reads this trace through the writer's own SQLite library; use it rather than a second reader
   * over the file. A trace that is off reads as empty, with `recording: false` on reports. */
  timings: Required<TraceTimingsReader> & ObservabilityReader;
  /** Records jobs, start-up steps, freezes, page paints, samples and run timing. Absent when the
   * trace is off. */
  signals?: ObservabilitySignalSink;
  /** Saves one crash before returning, for a crash handler. Absent when the trace is off. */
  fatal?: FatalCrashReporter;
}

/** A trace that is off holds nothing. */
function emptyTimings(): Required<ObservabilityReader> {
  const none = async () => ({ rows: [], truncated: false, recording: false });
  return {
    readAiRuns: none, readAiTotals: none, readErrorGroups: none, readCrashes: none, readResourceSamples: none,
    readResourceSeries: none, readFreezes: none, readJobs: none, readStartupSteps: none, readPagePaints: none,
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

function appTraceOf(trace: ReturnType<typeof openDefaultLocalTrace>): AppTrace {
  if (!trace) {
    return {
      port: createNoopObservabilityPort({}), aiTraceSink: noopAiTraceSink,
      clear: async () => ({ removed: 0 }), dispose: async () => {}, timings: emptyTimings(),
    };
  }
  return {
    port: trace.observability,
    aiTraceSink: trace.aiTraceSink,
    clear: (request = {}) => trace.clear(request),
    timings: trace.timings,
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
    maxAgeMs: retention?.maxAgeMs ?? APP_TRACE_RETENTION.maxAgeMs,
    maxBytes: retention?.maxBytes ?? APP_TRACE_RETENTION.maxBytes,
  };
}

/**
 * The one call a host makes for its own trace file, `<dataDir>/traces/<appName>.sqlite`: on in
 * development, off otherwise unless `enabled` is true. Outside development it defaults to `metadata`
 * capture. Rows are kept for 60 days and up to 250 MiB, oldest dropped first. Database queries of
 * 50 ms or less are only counted on their request span. Each process
 * start is recorded as a launch, and disposing records its clean stop. It never throws: an unusable
 * file or driver warns once and the app carries on.
 */
export function openAppTrace(
  required: { appName: string; dataDir: string; development: boolean },
  { enabled = required.development, appVersion, windowsRoot, ...options }: AppTraceOptions = {},
): AppTrace {
  if (!enabled) return appTraceOf(undefined);
  return appTraceOf(openLocalTrace(required, {
    ...options,
    // `??` rather than a spread order: an explicit `undefined` must not widen what is captured.
    capture: options.capture ?? (required.development ? 'full' : 'metadata'),
    recordDbQueries: options.recordDbQueries ?? 50,
    retention: appTraceRetention(options.retention),
  }, { appVersion, windowsRoot }));
}
