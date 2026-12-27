import { expect, it, vi } from 'vitest';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };
/** No system gives out a pid this high, so the process reads as gone. */
const GONE = 2_147_483_646;

it('reports a launch that ended unexpectedly once, unless it saved a crash for its own role', async () => {
  using memory = openTestTraceDatabase();
  const db = { ...memory.db, close: () => {} };
  const imported = vi.fn();
  const start = async () => {
    const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags },
      { launch: { role: 'daemon', readComputerModel: async () => undefined }, onCrashImported: imported });
    await store.flush({});
    await store.close({});
  };
  const endedLaunch = (id: string, role: string | null = 'daemon') => db.run({
    sql: `INSERT INTO launches (launch_id, app, scenario, "commit", pid, os, os_version, arch, memory_bytes,
      node_version, started_at, last_seen_at, role, end_noticed)
      VALUES (?, 'test', 'unit', 'abc', ?, 'linux', '1', 'x64', 1, '22', 1000, 2000, ?, 0)`,
    params: [id, GONE, role],
  });
  const savedCrash = (launchId: string, role: string) => db.run({
    sql: `INSERT INTO crashes (app, scenario, "commit", crash_id, occurred_at, role, launch_id)
      VALUES ('test', 'unit', 'abc', ?, 1500, ?, ?)`,
    params: [`saved-${launchId}`, role, launchId],
  });
  await start();

  await endedLaunch('killed');
  await start();
  await start();
  expect(imported.mock.calls).toEqual([[{
    at: 2000, role: 'daemon', appVersion: null, errorType: null, errorCode: null, traceId: null, message: null, stack: null,
    groupId: expect.stringMatching(/^[0-9a-f]{32}$/),
  }]]);

  await endedLaunch('saved-its-own');
  await savedCrash('saved-its-own', 'daemon');
  await endedLaunch('saved-a-child');
  await savedCrash('saved-a-child', 'renderer');
  await endedLaunch('legacy-saved-a-child', null);
  await savedCrash('legacy-saved-a-child', 'electron-renderer');
  await start();
  expect(await db.query({ sql: "SELECT launch_id FROM crashes WHERE reason = 'ended_unexpectedly' ORDER BY launch_id" }))
    .toEqual([{ launch_id: 'killed' }, { launch_id: 'legacy-saved-a-child' }, { launch_id: 'saved-a-child' }]);
  expect(imported).toHaveBeenCalledTimes(3);
  expect(await db.query({ sql: "SELECT message FROM errors WHERE error_id = 'ended-unexpectedly-killed'" })).toEqual([{
    message: 'process_crash: ended_unexpectedly. Records it had not yet written when it ended are lost and are not counted.',
  }]);
});
