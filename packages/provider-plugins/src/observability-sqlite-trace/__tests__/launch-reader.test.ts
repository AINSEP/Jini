import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readSlowestTraces, readTraceLaunches, readTraceTimings } from '../reader.js';
import { createSqliteTraceStore } from '../store.js';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };

it('tells an unexpected end from a running launch and filters timings by version', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-launches-'));
  const path = join(directory, 'trace.sqlite');
  const store = createSqliteTraceStore({ path, tags, open: () => openTestTraceDatabase(path).db },
    { launch: { appVersion: '2.0.0', readComputerModel: async () => undefined } });
  try {
    store.recordSpan({ spanId: 's1', traceId: 't1', parentSpanId: null, kind: 'custom', name: 'work', startedAt: 1_000 });
    store.finishSpan({ spanId: 's1', endedAt: 1_010, outcome: 'ok', failed: false });
    await store.flush({});

    // Two earlier launches without a clean stop: pid 11 is gone, pid 12 now belongs to a younger process.
    const other = openTestTraceDatabase(path).db;
    for (const [id, pid] of [['gone', 11], ['reused', 12], ['busy', 13]] as const) {
      await other.run({
        sql: `INSERT INTO launches (launch_id, app, scenario, "commit", pid, app_version, os, os_version, arch,
          memory_bytes, node_version, started_at, last_seen_at) VALUES (?, 'test', 'unit', 'abc', ?, '1.0.0', 'linux', '1', 'x64',
          1, '22', 1000, 2000)`, params: [id, pid],
      });
    }
    other.close({});

    const source = { path, processProbe: async (pid: number) => ({ alive: pid !== 11, startedAt: pid === 12 ? 900_000 : 500 }) };
    const { launches } = await readTraceLaunches(source, { since: 0 });
    expect(Object.fromEntries(launches.map(launch => [launch.appVersion === '2.0.0' ? 'own' : launch.launchId, launch.status])))
      .toEqual({ own: 'running', gone: 'ended_unexpectedly', reused: 'ended_unexpectedly', busy: 'running' });

    // Releases are distinct and can be discovered without probing every launch PID.
    const reader = createTraceObservabilityReader({ path, processProbe: async () => { throw new Error('Unexpected process probe'); } });
    expect(await reader.readVersions({ since: 0 })).toEqual({ truncated: false, rows: [
      { appVersion: '2.0.0' }, { appVersion: '1.0.0' },
    ] });
    expect(await reader.readVersions({ since: 0, limit: 1 })).toEqual({ truncated: true, rows: [
      { appVersion: '2.0.0' },
    ] });

    expect((await readTraceTimings({ path }, { since: 0, appVersion: '2.0.0' })).rows).toHaveLength(1);
    expect((await readTraceTimings({ path }, { since: 0, appVersion: '1.0.0' })).rows).toEqual([]);
    expect(await readSlowestTraces({ path }, { since: 0, arch: process.arch })).toHaveLength(1);
    expect(await readSlowestTraces({ path }, { since: 0, arch: 'other' })).toEqual([]);
  } finally {
    await store.close({});
    await rm(directory, { recursive: true, force: true });
  }
});

it('rejects comparison of the same version through the asynchronous reader contract', async () => {
  const reader = createTraceObservabilityReader({ path: ':memory:' });
  await expect(reader.readVersionComparison({ releaseKind: 'version', baseline: '1.0.0', candidate: '1.0.0' }))
    .rejects.toMatchObject({ code: 'sqlite_trace_invalid_timing_query', message: 'Choose two different releases.' });
});
