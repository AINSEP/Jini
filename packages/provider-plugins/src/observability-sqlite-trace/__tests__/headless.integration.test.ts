import { execFileSync } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { loadPackagedProviderPlugin, loadPackagedProviderPlugins } from '@jini-ai/plugins/host/node';
import { openSqliteTrace } from '../load.js';
import { createSqliteObservabilityProvider, createSqliteTraceProvider } from '../index.js';
import { buildProviderPlugin } from '../../../../../scripts/testing/provider-plugin.js';

// Use the README adapter with Node's native module even when Vitest transforms imports.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

type Binding = string | number | bigint | null | Uint8Array;
type Statement = { sql: string; params?: readonly Binding[] };

const open = ({ path }: { path: string }) => {
  const db = new DatabaseSync(path);
  return {
    exec: ({ sql }: { sql: string }) => { db.exec(sql); },
    run: ({ sql, params = [] }: Statement) => Number(db.prepare(sql).run(...params).changes),
    query: ({ sql, params = [] }: Statement) => db.prepare(sql).all(...params),
    transaction: async <T>({ work }: { work: () => T | Promise<T> }) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const value = await work();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        if (db.isTransaction) {
          try { db.exec('ROLLBACK'); }
          catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Could not roll back trace migration'); }
        }
        throw error;
      }
    },
    close: () => { if (db.isOpen) db.close(); },
  };
};

it('loads the packaged SQLite trace sink and reads a persisted AI run through the public reader', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'jini-headless-trace-'));
  try {
    const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const entry = await buildProviderPlugin({
      packageRoot, destinationPackageRoot: packageRoot, id: 'observability-sqlite-trace',
    }, { outputRoot: root });
    const settings = { path: path.join(root, 'trace.sqlite'), app: 'test' };
    const required = {
      manifestPath: path.join(root, entry.path, 'jini.plugin.json'), hostSdkVersion: '1.0.0',
      contract: 'ai_trace', id: 'sqlite_trace', settings,
    };
    await expect(loadPackagedProviderPlugin(required)).rejects.toMatchObject({
      code: 'observability_sqlite_trace_driver_missing', details: expect.stringContaining('optional.open is missing'),
    });
    const resource = await loadPackagedProviderPlugin(required, { factoryOptions: { open } });
    try {
      const sink = resource.port as AiTraceSink;
      sink.record({ kind: 'run_started', traceId: 'trace-1', runId: 'run-1', at: 123,
        agentId: 'agent', provider: 'provider', model: 'model', sessionId: null, input: null, tags: [] });
      await sink.flush?.();
    } finally { await resource.dispose({}); }

    // Resolve the built subpath at runtime so a clean source typecheck needs no previous dist.
    const reader = '@jini-ai/provider-plugins/observability-sqlite-trace/reader';
    const { readTraceTimeline }: typeof import('../reader.js') = await import(reader);
    const db = open(settings);
    try {
      const timeline = await readTraceTimeline({ db, by: { runId: 'run-1' } });
      expect(timeline.traces).toEqual(['trace-1']);
      expect(timeline.run).toMatchObject([{ app: 'test', trace_id: 'trace-1', run_id: 'run-1', started_at: 123, model: 'model' }]);
    } finally { db.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([true, undefined])('opens both providers from the sealed artifact and flushes them on close (recordAiCost %s)', async recordAiCost => {
  const root = await mkdtemp(path.join(tmpdir(), 'sqlite-trace-load-'));
  try {
    const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const artifact = await buildProviderPlugin({
      packageRoot, destinationPackageRoot: packageRoot, id: 'observability-sqlite-trace',
    }, { outputRoot: root });
    const directory = path.join(root, artifact.path);
    const manifestPath = path.join(directory, 'jini.plugin.json');
    const settings = {
      path: path.join(root, 'new', 'trace.sqlite'), app: 'host-fixture',
      ...(recordAiCost === undefined ? {} : { recordAiCost }),
    };
    const trace = await openSqliteTrace({ settings, loadProviders: loadPackagedProviderPlugins }, { manifestPath });
    try {
      trace.aiTrace.record({ kind: 'run_started', traceId: 'trace-2', runId: 'run-2', at: 123,
        agentId: 'agent', provider: 'provider', model: 'model', sessionId: null, input: null, tags: [] });
      trace.aiTrace.record({ kind: 'run_finished', traceId: 'trace-2', at: 124, outcome: 'succeeded', error: null,
        totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: 0.0123 } });
      trace.observability.trackRequest({ method: 'GET', path: '/health' }).end({ statusCode: 200, routePattern: '/health' });
    } finally {
      await trace.close();
      await trace.close();
    }
    const db = new DatabaseSync(settings.path, { readOnly: true });
    try {
      expect(db.prepare('SELECT cost_usd FROM runs').get()).toEqual({ cost_usd: recordAiCost ? 0.0123 : null });
      expect(db.prepare('SELECT run_id, app FROM runs').all()).toEqual([{ run_id: 'run-2', app: 'host-fixture' }]);
      expect(db.prepare('SELECT kind, name FROM spans').all()).toEqual([{ kind: 'http.request', name: 'GET /health' }]);
    } finally {
      db.close();
    }
    await appendFile(path.join(directory, 'server/index.mjs'), '\n// altered');
    await expect(openSqliteTrace({ settings, loadProviders: loadPackagedProviderPlugins }, { manifestPath })).rejects.toMatchObject({
      code: 'PROVIDER_PLUGIN_INTEGRITY_FAILED',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  // Building and importing the sealed artifact can take longer on a shared worker.
}, 25_000);


it('reports a corrupt database with the same fields on its incident and shutdown spans', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sqlite-trace-corrupt-'));
  const file = path.join(root, 'trace.sqlite');
  const onFailure = vi.fn();
  const end = vi.fn();
  const trackOperation = vi.fn((_input: { name: string }) => ({ end, run: <T>(work: () => T) => work() }));
  const reportError = vi.fn();
  try {
    await writeFile(file, Buffer.alloc(512, 0x78));
    const trace = await openSqliteTrace({
      settings: { path: file },
      loadProvider: async ({ settings }, { factoryOptions }) => {
        // Both factory registrations receive the same options from the loader.
        const { port, dispose } = createSqliteTraceProvider(settings, factoryOptions);
        return { port, dispose };
      },
    }, { manifestPath: 'unused-by-test-loader', onFailure, failureObservability: { trackOperation, reportError } });
    trace.aiTrace.record({ kind: 'run_started', traceId: 'trace-3', runId: 'run-3', at: 123,
      agentId: 'agent', provider: 'provider', model: 'model', sessionId: null, input: null, tags: [] });
    await trace.close();
    await trace.close();

    const fields = { kind: 'database_corrupt', 'db.sqlite.error_code': 26 };
    const error = expect.objectContaining({ ...fields,
      message: 'SQLite trace could not open the database: trace database is corrupt or is not a SQLite database (code 26). The batch was dropped.',
    });
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error, { ...fields, error });
    expect(reportError).toHaveBeenCalledExactlyOnceWith({ error, context: expect.objectContaining({ attributes: fields }) });
    expect(trackOperation.mock.calls).toEqual([
      [{ name: 'sqlite.trace.incident', attributes: fields }],
      [{ name: 'sqlite.trace.shutdown', attributes: fields }],
    ]);
    expect(end.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ outcome: 'failed', failed: true, attributes: fields }]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function writeFutureTraceInWal(file: string): void {
  // Exiting without closing leaves the new user_version in WAL, as after an interrupted writer.
  execFileSync(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA user_version = 999');
    process.exit(0);
  `, file]);
}

function writeFutureTraceInMainFile(file: string): void {
  const db = new DatabaseSync(file);
  try {
    // A rollback-journal file exposes the persistent header change made by enabling WAL.
    db.exec('PRAGMA journal_mode = DELETE; PRAGMA user_version = 999');
  } finally {
    db.close();
  }
}

it.each([
  { journal: 'rollback journal', writeFutureTrace: writeFutureTraceInMainFile },
  { journal: 'pending WAL', writeFutureTrace: writeFutureTraceInWal },
])('leaves a newer trace database with $journal byte-for-byte unchanged', async ({ writeFutureTrace }) => {
  const root = await mkdtemp(path.join(tmpdir(), 'sqlite-trace-future-'));
  const file = path.join(root, 'trace.sqlite');
  const onFailure = vi.fn();
  try {
    writeFutureTrace(file);
    const before = await readFile(file);
    const trace = await openSqliteTrace({
      settings: { path: file },
      loadProvider: async ({ settings }, { factoryOptions }) => createSqliteTraceProvider(settings, factoryOptions),
    }, { manifestPath: 'unused-by-test-loader', onFailure });
    try {
      trace.aiTrace.record({ kind: 'run_started', traceId: 'future', runId: 'future', at: 123,
        agentId: 'agent', provider: 'provider', model: 'model', sessionId: null, input: null, tags: [] });
    } finally {
      await trace.close();
    }
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(expect.any(Error), expect.objectContaining({
      kind: 'migration_failed', 'db.sqlite.error_code': 'sqlite_trace_unsupported_schema',
    }));
    expect(await readFile(file)).toEqual(before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('records costs and short standalone queries together', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'trace-settings-'));
  try {
    const settings = { path: path.join(root, 'trace.sqlite'), recordAiCost: true, recordDbQueries: 'every' as const };
    const trace = await openSqliteTrace({
      settings, loadProvider: async ({ contract, settings }, { factoryOptions }) => contract === 'observability'
        ? createSqliteObservabilityProvider(settings, factoryOptions) : createSqliteTraceProvider(settings, factoryOptions),
    }, { manifestPath: 'unused-by-test-loader' });
    try {
      trace.aiTrace.record({ kind: 'run_started', traceId: 'trace', runId: 'run', at: 123,
        agentId: 'agent', provider: 'provider', model: 'model', sessionId: null, input: null, tags: [] });
      trace.aiTrace.record({ kind: 'run_finished', traceId: 'trace', at: 124, outcome: 'succeeded', error: null,
        totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: 0.0123 } });
      trace.observability.recordFinished!({ kind: 'db.query', name: 'db', startedAt: 125, durationMs: 0, failed: false, outcome: 'select' });
    } finally {
      await trace.close();
    }
    using db = new DatabaseSync(settings.path, { readOnly: true });
    expect(db.prepare('SELECT cost_usd FROM runs').get()).toEqual({ cost_usd: 0.0123 });
    expect(db.prepare("SELECT kind FROM spans WHERE kind = 'db.query'").all()).toEqual([{ kind: 'db.query' }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
