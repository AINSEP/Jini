import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createFanOutAiTraceSink, noopAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { combineObservabilityPorts } from '@jini-ai/diagnostics/observability';
import { createTracker } from '@jini-ai/diagnostics/observability/node';
import { createSqliteAiTraceSink } from './ai-trace-sink.js';
import { defaultTraceRetention } from './configuration.js';
import { adaptTraceDriver, enableTraceWal } from './node-database.js';
import { createSqliteTraceObservabilityPort } from './observability-port.js';
import type { TraceRetention } from './retention.js';
import { createSqliteTraceStore } from './store.js';

type BetterSqliteConnection = Omit<Parameters<typeof adaptTraceDriver>[0], 'inTransaction' | 'prepare'> & {
  readonly inTransaction: boolean;
  prepare(sql: string): ReturnType<Parameters<typeof adaptTraceDriver>[0]['prepare']> & {
    get(): { user_version?: unknown } | undefined;
  };
};
type BetterSqlite = new (path: string, options: { timeout: number }) => BetterSqliteConnection;
const require = createRequire(import.meta.url);

export interface DefaultLocalObservabilityOptions {
  path?: string;
  retention?: Partial<TraceRetention>;
  extraSinks?: readonly ObservabilityPort[];
  aiTraceSinks?: readonly AiTraceSink[];
}

function openLocalTrace(
  { appName, dataDir }: { appName: string; dataDir: string },
  { path, retention }: DefaultLocalObservabilityOptions,
) {
  let warned = false;
  const warn = (reason: string) => {
    // Several writes can encounter the same storage problem. Report it once per helper.
    if (warned) return;
    warned = true;
    try { console.warn(`OBSERVABILITY_SQLITE_UNAVAILABLE: ${reason}`); }
    catch { /* Logging must never fail application startup. */ }
  };
  let Database: BetterSqlite;
  try {
    Database = require('better-sqlite3') as BetterSqlite;
    // Loading the module alone won't detect a missing or incompatible native binary.
    new Database(':memory:', { timeout: 5000 }).close();
  } catch {
    warn('Install better-sqlite3 and check that its native binary matches this Node runtime.');
    return;
  }
  try {
    return createSqliteTraceStore({
      path: path ?? join(dataDir, 'traces', `${encodeURIComponent(appName)}.sqlite`),
      tags: { app: appName, scenario: 'default', commit: 'unknown' },
      retention: { ...defaultTraceRetention, ...retention },
      open: ({ path: tracePath }) => {
        mkdirSync(dirname(tracePath), { recursive: true, mode: 0o700 });
        const db = new Database(tracePath, { timeout: 5000 });
        enableTraceWal(db);
        return adaptTraceDriver({
          exec: sql => db.exec(sql),
          prepare: sql => db.prepare(sql),
          inTransaction: () => db.inTransaction,
          close: () => db.close(),
        });
      },
    }, { onFailure: ({ error }) => { if (error instanceof Error) warn(error.message); } });
  } catch (error) {
    // Storage configuration can fail before the lazy database open.
    warn(error instanceof Error ? error.message : 'Unable to configure trace storage.');
    return;
  }
}

/** Composes local diagnostics and host-supplied destinations. Close drains the local store. */
export function createDefaultLocalObservability(
  required: { appName: string; dataDir: string },
  options: DefaultLocalObservabilityOptions = {},
) {
  const store = openLocalTrace(required, options);
  const ports = [...(options.extraSinks ?? [])];
  const aiTraceSinks = [...(options.aiTraceSinks ?? [])];
  // Keep independent exporters active even when the optional local driver cannot load.
  if (store) {
    ports.unshift(createSqliteTraceObservabilityPort({ store }));
    aiTraceSinks.unshift(createSqliteAiTraceSink({ store }));
  }
  const observability = combineObservabilityPorts({ ports });
  return {
    observability,
    // An unavailable driver with no other AI destination uses the existing noop sink.
    aiTraceSink: aiTraceSinks.length === 0 ? noopAiTraceSink : createFanOutAiTraceSink({ sinks: aiTraceSinks }),
    tracker: createTracker({ observability }),
    close: async () => { await store?.close({}); },
  };
}
