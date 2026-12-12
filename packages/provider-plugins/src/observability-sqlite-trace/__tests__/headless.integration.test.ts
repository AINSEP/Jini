import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { loadPackagedProviderPlugin } from '@jini-ai/plugins/host/node';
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
