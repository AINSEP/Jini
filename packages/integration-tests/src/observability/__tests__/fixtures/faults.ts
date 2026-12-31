import { get } from 'node:http';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { verifyObservability } from '@jini-ai/core/errors/testing';
import { createTracker } from '@jini-ai/observability/node';
import type { ObservabilityServer } from '@jini-ai/observability/server';
import { runProgram } from '@jini-ai/platform/process';
import { openSqliteTraceReadConnection } from '@jini-ai/provider-plugins/observability-sqlite-trace/load';

function snapshot(path: string) {
  using db = openSqliteTraceReadConnection({ path });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  return tables.flatMap(({ name }) => {
    if (typeof name !== 'string' || !/^[a-z_]+$/.test(name)) throw new Error('Unexpected trace table');
    return db.prepare('SELECT * FROM "' + name + '"').all();
  });
}

export async function checkFixture(obs: ObservabilityServer, db: DatabaseSync, origin: string, dataDir: string) {
  const { observability, aiTraceSink } = obs.recorder;
  await verifyObservability({
    observability, aiTraceSink, tracker: port => createTracker({ observability: port }),
    failQuery() {
      const query = observability.trackDbQuery({ system: 'sqlite' });
      try { query.run(() => db.prepare('SELECT * FROM seed_table').get()); }
      catch (error) { query.end({ operation: 'select', table: 'seed_table', error }); return; }
      throw new Error('Expected a missing table');
    },
    async killChild(secret) {
      const child = runProgram({ command: process.execPath, label: 'helper', signal: AbortSignal.timeout(5000),
        args: ['-e', "console.error(process.env.SEED); process.kill(process.pid, 'SIGTERM')"],
        timeout: 3000, maxStdout: 500, env: { SEED: secret }, observability,
        messages: { timeout: 'timeout', overflow: 'overflow', refused: 'refused' } });
      await child.then(() => { throw new Error('Child survived'); }, () => {});
    },
    refuseRequest: () => new Promise((resolve, reject) => {
      get(origin + '/seed-refusal', response => { response.resume(); resolve(response.statusCode ?? 0); }).on('error', reject);
    }),
    fillQueue() {
      for (let i = 0; i < 2100; i++) obs.recorder.record({ kind: 'resource_sample', at: Date.now() + i, pid: 1,
        role: 'site-server', rss: 1, heapUsed: 1, external: null, arrayBuffers: null, cpuCores: null });
    },
    async read() {
      const losses = await obs.readLosses();
      return { records: snapshot(join(dataDir, 'traces', 'observability-fixture.sqlite')), dropped: losses.dropped ?? 0 };
    },
  });
}
