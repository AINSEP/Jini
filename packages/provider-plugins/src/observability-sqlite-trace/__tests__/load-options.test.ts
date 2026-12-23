import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { createSqliteObservabilityProvider, createSqliteTraceProvider } from '../index.js';
import { openSqliteTrace, type SqliteTraceProviderLoader } from '../load.js';

const loadProvider: SqliteTraceProviderLoader = async ({ contract, settings }, { factoryOptions }) => (
  contract === 'ai_trace' ? createSqliteTraceProvider(settings, factoryOptions) : createSqliteObservabilityProvider(settings, factoryOptions)
);

it('records the launch and hands back a crash reporter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jini-trace-load-options-'));
  const path = join(root, 'trace.sqlite');
  try {
    const trace = await openSqliteTrace({ settings: { path }, loadProvider }, {
      manifestPath: 'unused-by-test-loader', launch: { appVersion: '1.2.3' }, homeDir: '/srv/people/dana', appRoot: '/srv/app',
    });
    const saved = trace.fatal?.reportFatal({
      crash: { kind: 'process_crash', crashId: 'c1', at: 1_000, role: 'daemon', launchId: null, appVersion: '1.2.3', reason: 'oom', exitCode: null },
    });
    expect(saved).toEqual({ saved: true });
    expect(await readdir(`${path}.crashes`)).toHaveLength(1);
    await trace.close();

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('SELECT app_version, active_connections FROM launches').all()).toEqual([{ app_version: '1.2.3', active_connections: 0 }]);
    } finally {
      db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('forwards only the options the host gave', async () => {
  const loadProviders = vi.fn(async (_required: unknown, _options: { factoryOptions: Readonly<Record<string, unknown>> }) => (
    { ports: new Map<string, unknown>(), dispose: async () => {} }
  ));
  const settings = { path: ':memory:' };
  const bare = await openSqliteTrace({ settings, loadProviders }, { manifestPath: 'unused-by-test-loader' });
  await openSqliteTrace({ settings, loadProviders }, { manifestPath: 'unused-by-test-loader', homeDir: '/srv/people/dana', appRoot: '/srv/app' });

  expect(bare).not.toHaveProperty('fatal');
  const [first, second] = loadProviders.mock.calls.map(([, options]) => Object.keys(options.factoryOptions));
  expect(first).not.toEqual(expect.arrayContaining(['homeDir']));
  expect(first).not.toEqual(expect.arrayContaining(['launch']));
  expect(second).toEqual(expect.arrayContaining(['homeDir', 'appRoot']));
});
