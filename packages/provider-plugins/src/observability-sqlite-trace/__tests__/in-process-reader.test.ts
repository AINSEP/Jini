import type { ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import { createBrowserObservabilityPort } from '@jini-ai/observability';
import { mountObservabilityRoutes } from '@jini-ai/observability/routes';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openAppFailureRecord, openAppTrace } from '../default.js';

const opened = vi.hoisted(() => [] as { path: string; readonly: boolean }[]);

vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, homedir: vi.fn(os.homedir) };
});

vi.mock('node:module', async importOriginal => {
  const module = await importOriginal<typeof import('node:module')>();
  const { DatabaseSync } = module.createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  // Stands in for the better-sqlite3 driver, so the test sees every connection made through it.
  class Driver {
    private readonly db: InstanceType<typeof DatabaseSync>;
    constructor(path: string, options: { readonly?: boolean }) {
      opened.push({ path, readonly: options.readonly ?? false });
      this.db = new DatabaseSync(path, { readOnly: options.readonly ?? false });
    }
    exec(sql: string) { this.db.exec(sql); }
    prepare(sql: string) { return this.db.prepare(sql); }
    get inTransaction() { return this.db.isTransaction; }
    close() { this.db.close(); }
  }
  return {
    ...module,
    createRequire: (from: string) => (name: string) => (name === 'better-sqlite3' ? Driver : module.createRequire(from)(name)),
  };
});

it('reads an open app trace through the writer\'s own driver, including what is still queued', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'trace-reader-'));
  const builtin = vi.spyOn(process, 'getBuiltinModule');
  const trace = openAppTrace({ appName: 'test', dataDir, development: true });
  try {
    trace.port.trackOperation({ name: 'load-page' }).end({ outcome: 'completed', failed: false });
    const { rows } = await trace.timings.readTimings({});

    expect(rows.map(row => row.name)).toContain('load-page');
    expect(opened).toContainEqual({ path: join(dataDir, 'traces', 'test.sqlite'), readonly: true });
    // A second SQLite library on the same file would drop the writer's locks when it closed.
    expect(builtin).not.toHaveBeenCalledWith('node:sqlite');
  } finally {
    await trace.dispose();
    builtin.mockRestore();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('reads a trace that is off as empty', async () => {
  const { timings } = openAppTrace({ appName: 'test', dataDir: '.', development: false });
  expect(await timings.readTimings({})).toEqual({ rows: [], truncated: false, recording: false });
  expect(await timings.readSlowest({})).toEqual([]);
  expect(await timings.readLaunches!({})).toEqual({ launches: [], truncated: false, recording: false });
});

it('finds browser-serving history from desktop mode with no explicit data directory', async () => {
  const home = mkdtempSync(join(tmpdir(), 'trace-home-'));
  vi.mocked(homedir).mockReturnValue(home);
  const host = { appName: 'fixture', development: true };
  const browser = openAppTrace(host, { processRole: 'site-server' });
  try {
    browser.port.trackOperation({ name: 'browser-work' }).end({ outcome: 'completed', failed: false });
    await browser.dispose();
    const desktop = openAppTrace(host, { processRole: 'main' });
    try {
      const { rows } = await desktop.timings.readTimings({ since: 0 });
      expect(rows.map(({ name, count }) => [name, count])).toEqual([['browser-work', 1]]);
      expect(opened).toContainEqual({ path: join(home, '.jini', 'observability', 'traces', 'fixture.sqlite'), readonly: true });
    } finally {
      await desktop.dispose();
    }
  } finally {
    await browser.dispose();
    vi.mocked(homedir).mockReset();
    rmSync(home, { recursive: true, force: true });
  }
});

it('records masked failures by default and honors the persisted preference without a restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'failure-record-'));
  const host = { appName: 'fixture', dataDir };
  const exact = 'fixture private value';
  const trace = openAppFailureRecord(host, { exactSecrets: [exact] });
  try {
    expect(trace.settings.read()).toEqual({ enabled: true });
    trace.port.trackOperation({ name: 'load' }).end({ outcome: 'ok', failed: false });
    trace.port.reportError({ error: new Error('warning'), context: { operation: 'warn', level: 'warning' } });
    trace.port.reportError({ error: new Error(`Save failed with ${exact}`), context: { operation: 'save' } });
    const finish = { kind: 'run_finished' as const, at: Date.now(),
      totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } };
    trace.aiTraceSink.record({ ...finish, traceId: 'success', outcome: 'succeeded', error: null });
    trace.aiTraceSink.record({ ...finish, traceId: 'failure', outcome: 'failed',
      error: { message: 'Runner failed: password=fixture123', code: null } });
    expect((await trace.timings.readAiRuns({ since: 0 })).rows).toEqual([]);
    const errors = await trace.timings.readErrorGroups({ since: 0 });
    expect(errors.rows).toHaveLength(2);
    expect(JSON.stringify(errors)).toContain('Save failed');
    expect(JSON.stringify(errors)).not.toContain(exact);
    expect(errors.rows).toEqual(expect.arrayContaining([expect.objectContaining({ origin: 'ai', count: 1, message: expect.stringContaining('Runner failed') })]));
    expect(JSON.stringify(errors)).not.toContain('fixture123');
    expect((await trace.timings.readTimings({ since: 0 })).rows).toEqual([]);

    expect(trace.settings.set({ enabled: false })).toEqual({ enabled: false });
    expect(trace.port.reportError({ error: new Error('ignored'), context: { operation: 'save' } })).toBe(false);
    trace.aiTraceSink.record({ ...finish, traceId: 'disabled', outcome: 'failed', error: null });
    expect((await trace.timings.readErrorGroups({ since: 0 })).rows).toEqual(errors.rows);
    expect((await trace.timings.readAiRuns({ since: 0 })).rows).toEqual([]);
    await trace.dispose();

    const reopened = openAppFailureRecord(host);
    try {
      expect(reopened.settings.read()).toEqual({ enabled: false });
      expect(reopened.settings.set({ enabled: true })).toEqual({ enabled: true });
      expect(reopened.port.reportError({ error: new Error('recorded again'), context: { operation: 'reload' } })).not.toBe(false);
      const rows = (await reopened.timings.readErrorGroups({ since: 0 })).rows;
      expect(rows.reduce((count, row) => count + row.count, 0)).toBe(3);
    } finally {
      await reopened.dispose();
    }
  } finally {
    await trace.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('expires rows more than 30 days old even when recording is off', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'failure-retention-'));
  const host = { appName: 'fixture', dataDir };
  const now = Date.now();
  const day = 24 * 60 * 60 * 1_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 31 * day);
  const trace = openAppFailureRecord(host);
  try {
    trace.port.reportError({ error: new Error('old'), context: { operation: 'old' } });
    expect((await trace.timings.readErrorGroups({ since: 0 })).rows).toHaveLength(1);
    clock.mockReturnValue(now - 29 * day);
    trace.port.reportError({ error: new Error('recent'), context: { operation: 'recent' } });
    // The two diagnostics are separate groups before the older one expires.
    // Separate messages are separate groups even when both throws share a source location.
    const groups = (await trace.timings.readErrorGroups({ since: 0 })).rows;
    expect(groups.map(({ count, message }) => ({ count, message }))).toEqual([
      { count: 1, message: 'recent' }, { count: 1, message: 'old' },
    ]);
    trace.settings.set({ enabled: false });
    await trace.dispose();
    clock.mockRestore();

    const reopened = openAppFailureRecord(host);
    try {
      await vi.waitFor(async () => {
        expect((await reopened.timings.readErrorGroups({ since: 0 })).rows).toMatchObject([{ count: 1, message: 'recent' }]);
      });
    } finally {
      await reopened.dispose();
    }
  } finally {
    clock.mockRestore();
    await trace.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('finds masked failures in an installed Electron app with full tracing off', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'desktop-record-'));
  const original = Object.getOwnPropertyDescriptor(process.versions, 'electron');
  Object.defineProperty(process.versions, 'electron', { configurable: true, value: '40.0.0' });
  try {
    const trace = openAppTrace({ appName: 'fixture', dataDir, development: false }, { exactSecrets: ['private-value'] });
    try {
      trace.port.reportError({ error: new Error('Save failed private-value'), context: { operation: 'save' } });
      const errors = await trace.timings.readErrorGroups!({ since: 0 });
      expect(errors.rows).toHaveLength(1);
      expect(JSON.stringify(errors)).not.toContain('private-value');
      expect((await trace.timings.readTimings({})).rows).toEqual([]);
    } finally { await trace.dispose(); }
  } finally {
    if (original) Object.defineProperty(process.versions, 'electron', original);
    else Reflect.deleteProperty(process.versions, 'electron');
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('keeps the loopback host and safe failure reason through browser delivery and timing reads', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'browser-timing-'));
  const trace = openAppTrace({ appName: 'test', dataDir, development: true });
  const routes = new Map<string, ObservabilityRoute>();
  mountObservabilityRoutes({
    host: { mount: route => { routes.set(route.id, route); } },
    reader: createTraceObservabilityReader({ path: ':memory:' }),
  }, {
    origin: { originPolicy: { isSameOrigin: () => true } }, ingest: { observability: trace.port },
  });
  let body = '';
  const browser = createBrowserObservabilityPort({ path: 'https://example.test/browser' }, {
    fetch: async (input, init) => {
      body = String(init?.body);
      return routes.get('browser_measurements')!.handler({ request: new Request(input, init), params: {} });
    },
  });
  try {
    const url = 'http://user:password@127.0.0.1:8080/private-path?query=value';
    browser.trackOutboundCall({ method: 'POST', url }).end({ error: new TypeError('Failed to fetch ' + url) });
    await browser.flush();
    expect.soft(body).not.toMatch(/password|private-path|query=value/);
    expect.soft(body).toContain('http://localhost:8080');
    const { rows } = await trace.timings.readTimings({});
    expect.soft(rows[0]?.name).toBe('POST localhost');
    expect(rows[0]?.failure?.reasons[0]?.text).toBe('Failed to fetch');
  } finally {
    await trace.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
