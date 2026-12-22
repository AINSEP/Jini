import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { createSqliteAiTraceSink } from './ai-trace-sink.js';
import { defaultTraceRetention, readSqliteTraceConfiguration } from './configuration.js';
import { adaptTraceDriver, enableTraceWal } from './node-database.js';
import { createSqliteTraceObservabilityPort } from './observability-port.js';
import type { LocalTraceOpenOptions } from '@jini-ai/core/contracts/observability';
import { createSqliteTraceStore } from './store.js';

type BetterSqliteConnection = Omit<Parameters<typeof adaptTraceDriver>[0], 'inTransaction' | 'prepare'> & {
  readonly inTransaction: boolean;
  prepare(sql: string): ReturnType<Parameters<typeof adaptTraceDriver>[0]['prepare']> & {
    get(): { user_version?: unknown } | undefined;
  };
};
type BetterSqlite = new (path: string, options: { timeout: number }) => BetterSqliteConnection;
const require = createRequire(import.meta.url);

/** The newer options are redeclared so the type also holds with an older `@jini-ai/core` peer. */
export interface DefaultSqliteTraceOptions extends Omit<LocalTraceOpenOptions, 'retention'> {
  retention?: LocalTraceOpenOptions['retention'] | false;
  onFailure?: (failure: { error: Error }) => void;
  scenario?: string;
  commit?: string;
  capture?: 'full' | 'metadata';
}

/** Open the optional driver and compose both local trace ports over one store. */
export function openDefaultLocalTrace(
  { appName, dataDir }: { appName: string; dataDir: string },
  { path, retention, scenario, commit, onFailure, capture }: DefaultSqliteTraceOptions = {},
) {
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
      app: appName, scenario, commit, capture,
      ...(retention === false ? {} : { ...defaultTraceRetention, ...retention }),
    } });
    const store = createSqliteTraceStore({
      path: settings.path,
      capture: settings.capture,
      tags: { app: settings.app, scenario: settings.scenario, commit: settings.commit },
      ...(retention === false ? {} : { retention: settings.retention ?? defaultTraceRetention }),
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
    }, { onFailure: ({ error }) => {
      // Store failures carry safe text: the operation and SQLite result code, no SQL or driver message.
      if (!(error instanceof Error)) return;
      const { message } = error;
      warn(message);
      report(error);
    } });
    return {
      observability: createSqliteTraceObservabilityPort({ store }),
      aiTraceSink: createSqliteAiTraceSink({ store }),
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
