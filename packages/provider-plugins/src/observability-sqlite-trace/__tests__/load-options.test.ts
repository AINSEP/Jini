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
    const trace = await openSqliteTrace({ settings: { path, capture: 'full' }, loadProvider }, {
      manifestPath: 'unused-by-test-loader', launch: { appVersion: '1.2.3' }, homeDir: '/srv/people/dana', appRoot: '/srv/app',
    });
    expect(trace.importTrace).toBeTypeOf('function');
    const saved = trace.fatal?.reportFatal({
      crash: { kind: 'process_crash', crashId: 'c1', at: 1_000, role: 'daemon', launchId: null, appVersion: '1.2.3', reason: 'oom', exitCode: null },
    });
    expect(saved).toEqual({ saved: true });
    expect(await readdir(`${path}.crashes`)).toHaveLength(1);
    trace.observability.reportError({ error: new Error('cannot read /srv/people/dana/notes.txt'), context: { operation: 'load' } });
    await trace.close();

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('SELECT app_version, active_connections FROM launches').all()).toEqual([{ app_version: '1.2.3', active_connections: 0 }]);
      // The home folder reached the store: nothing else marks this path as a user's.
      expect(db.prepare("SELECT message FROM errors WHERE operation = 'load'").all()).toEqual([{ message: 'cannot read ~/notes.txt' }]);
    } finally {
      db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('forwards only the options the host gave, with their values', async () => {
  const loadProviders = vi.fn(async (_required: unknown, _options: { factoryOptions: Readonly<Record<string, unknown>> }) => (
    { ports: new Map<string, unknown>(), dispose: async () => {} }
  ));
  const settings = { path: ':memory:' };
  const given = {
    homeDir: '/srv/people/dana', appRoot: '/srv/app', launch: { appVersion: '1.2.3' }, minifiedOrigins: ['page' as const],
  };
  const onFailure = vi.fn();
  const bare = await openSqliteTrace({ settings, loadProviders }, { manifestPath: 'unused-by-test-loader' });
  await openSqliteTrace({ settings, loadProviders }, {
    manifestPath: 'unused-by-test-loader', exactSecrets: ['orchid-lantern'], onFailure, ...given,
  });

  expect(bare).not.toHaveProperty('fatal');
  expect(bare).not.toHaveProperty('signals');
  const [first, second] = loadProviders.mock.calls.map(([, options]) => options.factoryOptions);
  const always = ['exactSecrets', 'failureObservability', 'onFailure', 'onFatalReporter', 'onImporter', 'onSignalSink', 'open'];
  expect(Object.keys(first!).sort()).toEqual(always);
  expect(first!.exactSecrets).toEqual([]);
  expect(Object.keys(second!).sort()).toEqual([...always, ...Object.keys(given)].sort());
  expect(second).toMatchObject({ exactSecrets: ['orchid-lantern'], ...given });
  const event = { error: new Error('write failed') };
  (second!.onFailure as (failure: typeof event) => void)(event);
  expect(onFailure.mock.calls).toEqual([[event.error, event]]);
});
