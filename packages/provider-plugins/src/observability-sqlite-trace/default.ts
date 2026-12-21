import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createSqliteAiTraceSink } from './ai-trace-sink.js';
import { defaultTraceRetention, readSqliteTraceConfiguration } from './configuration.js';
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

export interface DefaultSqliteTraceOptions {
  path?: string;
  retention?: Partial<TraceRetention>;
}

/** Open the optional driver and compose both local trace ports over one store. */
export function openDefaultLocalTrace(
  { appName, dataDir }: { appName: string; dataDir: string },
  { path, retention }: DefaultSqliteTraceOptions = {},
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
    // Validate overrides before retention can delete rows in an existing trace file.
    const settings = readSqliteTraceConfiguration({ settings: {
      path: path ?? join(dataDir, 'traces', `${encodeURIComponent(appName)}.sqlite`),
      app: appName, ...defaultTraceRetention, ...retention,
    } });
    const store = createSqliteTraceStore({
      path: settings.path,
      tags: { app: settings.app, scenario: settings.scenario, commit: settings.commit },
      retention: settings.retention ?? defaultTraceRetention,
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
    return {
      observability: createSqliteTraceObservabilityPort({ store }),
      aiTraceSink: createSqliteAiTraceSink({ store }),
      close: () => store.close({}),
    };
  } catch (error) {
    // Storage configuration can fail before the lazy database open.
    warn(error instanceof Error ? error.message : 'Unable to configure trace storage.');
    return;
  }
}
