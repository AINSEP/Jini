import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDefaultLocalTrace } from '../default.js';
import { openSqliteTraceDatabase, openSqliteTraceReadConnection as openReader } from '../load.js';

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

it('shows known model costs only when the local trace opts in', async () => {
  const app = { appName: 'test', dataDir };
  const driver = { open: openSqliteTraceDatabase, openReader };
  const trace = openDefaultLocalTrace(app, { ...driver, recordAiCost: true })!;
  const now = Date.now();
  try {
    trace.aiTraceSink.record({ kind: 'run_started', traceId: 'costed', runId: 'costed', at: now - 2_000, agentId: 'agent',
      provider: null, model: 'model', sessionId: null, input: null, tags: [] });
    trace.aiTraceSink.record({ kind: 'model_turn', traceId: 'costed', turnId: 'turn', index: 0, startedAt: now - 2_000, endedAt: now - 1_000,
      model: 'model', input: null, output: null, reasoning: null, usage: null, costUsd: 0.0123, costSource: 'estimated',
      ttftMs: 100, stopReason: null, error: null });
    expect((await trace.timings.readAiRuns({ since: 0 })).rows).toMatchObject([{ costUsd: 0.0123, firstReplyMs: 100 }]);
    trace.aiTraceSink.record({ kind: 'run_finished', traceId: 'costed', at: now, outcome: 'succeeded', error: null,
      totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: 0.0223 } });
    expect((await trace.timings.readAiTotals({ since: 0 })).rows).toMatchObject([{ costUsd: 0.0223, firstReplyP50Ms: 100 }]);
  } finally {
    await trace.close();
  }

  const defaultTrace = openDefaultLocalTrace(app, driver)!;
  try {
    const { rows } = await defaultTrace.timings.readAiRuns({ since: 0 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('costUsd');
  } finally {
    await defaultTrace.close();
  }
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
