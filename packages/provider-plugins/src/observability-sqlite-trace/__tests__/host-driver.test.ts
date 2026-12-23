import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDefaultLocalTrace } from '../default.js';
import { openSqliteTraceDatabase } from '../load.js';

const loaded = vi.hoisted(() => [] as string[]);

vi.mock('node:module', async importOriginal => {
  const module = await importOriginal<typeof import('node:module')>();
  return {
    ...module,
    createRequire: (from: string) => Object.assign((name: string) => {
      if (name !== 'better-sqlite3') return module.createRequire(from)(name);
      loaded.push(name);
      throw new Error('better-sqlite3 must not be loaded');
    }, { resolve: module.createRequire(from).resolve }),
  };
});

const crash = (crashId: string) => ({
  kind: 'process_crash' as const, crashId, at: Date.now(), role: 'daemon' as const, launchId: null,
  appVersion: '1.0.0', reason: 'oom' as const, exitCode: null,
});
const openReader = ({ path }: { path: string }) => new DatabaseSync(path, { readOnly: true, timeout: 5000 });
let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'trace-host-driver-'));
  loaded.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

it('writes, reads, clears and saves a crash with node:sqlite and no better-sqlite3', async () => {
  const onFailure = vi.fn();
  const trace = openDefaultLocalTrace(
    { appName: 'test', dataDir },
    { open: openSqliteTraceDatabase, openReader, onFailure },
  )!;
  trace.observability.trackOperation({ name: 'save' }).end({ outcome: 'completed', failed: false });
  expect((await trace.timings.readTimings({})).rows).toEqual([expect.objectContaining({ name: 'save', count: 1 })]);
  await trace.clear({});
  expect((await trace.timings.readTimings({})).rows).toEqual([]);
  expect(trace.fatal!.reportFatal({ crash: crash('c1'), error: new Error('boom') })).toEqual({ saved: true });
  await trace.close();
  const again = openDefaultLocalTrace({ appName: 'test', dataDir }, { open: openSqliteTraceDatabase, openReader, onFailure })!;
  // A crash file is read into the trace when the store next opens it.
  await again.clear({ before: 0 });
  expect((await again.timings.readCrashes({})).rows).toHaveLength(1);
  await again.close();
  expect(onFailure).not.toHaveBeenCalled();
  expect(loaded).toEqual([]);
});

it.each([
  [{ open: openSqliteTraceDatabase }, 'openReader'],
  [{ openReader }, 'open'],
] as const)('refuses one opener without the other and names the missing one', async (given, missing) => {
  const onFailure = vi.fn();
  // Plain JavaScript can pass what the types refuse.
  expect(openDefaultLocalTrace({ appName: 'test', dataDir }, { ...given, onFailure } as never)).toBeUndefined();
  await vi.waitFor(() => expect(onFailure).toHaveBeenCalledOnce());
  expect(onFailure).toHaveBeenCalledWith({ error: expect.objectContaining({
    code: 'sqlite_trace_driver_incomplete', message: expect.stringContaining(`but ${missing} is missing`),
  }) });
  expect(loaded).toEqual([]);
});

it('returns undefined and reports once when the host opener throws', async () => {
  const onFailure = vi.fn();
  const cause = new Error('no such library');
  expect(openDefaultLocalTrace(
    { appName: 'test', dataDir },
    { open: () => { throw cause; }, openReader, onFailure },
  )).toBeUndefined();
  await vi.waitFor(() => expect(onFailure).toHaveBeenCalledOnce());
  expect(onFailure.mock.calls[0]![0].error).toMatchObject({ cause });
  expect(console.warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^OBSERVABILITY_SQLITE_UNAVAILABLE: The host SQLite opener failed/));
});
