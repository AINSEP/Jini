import { isNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { expect, it, vi } from 'vitest';
import { openAppTrace, openDefaultLocalTrace } from '../default.js';
import { createSqliteTraceStore } from '../store.js';

vi.mock('node:module', async importOriginal => {
  const module = await importOriginal<typeof import('node:module')>();
  // A driver that only has to load: the store is mocked, so no database is ever opened through it.
  return { ...module, createRequire: () => () => class { close() {} } };
});
vi.mock('../store.js', () => ({ createSqliteTraceStore: vi.fn(() => ({ close: async () => {} })) }));

const open = (options: Parameters<typeof openDefaultLocalTrace>[1]) => {
  vi.mocked(createSqliteTraceStore).mockClear();
  openDefaultLocalTrace({ appName: 'test', dataDir: '.' }, options);
  return vi.mocked(createSqliteTraceStore).mock.calls[0]!;
};

it('tags records with the scenario and commit it is given', () => {
  expect(open({ scenario: 'smoke', commit: 'abc123' })[0].tags).toEqual({ app: 'test', scenario: 'smoke', commit: 'abc123' });
  expect(open({})[0].tags).toEqual({ app: 'test', scenario: 'default', commit: 'unknown' });
});

it('passes no retention to the store when retention is false', () => {
  expect(open({ retention: false })[0]).not.toHaveProperty('retention');
  expect(open({})[0]).toHaveProperty('retention');
});

it('forwards an explicit synchronous mode and preserves the opener default otherwise', () => {
  expect(open({ synchronous: 'full' })[0].synchronous).toBe('full');
  expect(open({})[0]).not.toHaveProperty('synchronous');
});

it('hands store failures to onFailure and contains a throwing reporter', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const onFailure = vi.fn(() => { throw new Error('reporter broke'); });
    const failures = open({ onFailure })[1]!.onFailure!;
    const error = new Error('write failed: SQLITE_FULL');
    expect(() => { failures({ error } as never); failures({ error } as never); }).not.toThrow();
    expect(onFailure.mock.calls).toEqual([[{ error }], [{ error }]]);
    // Every failure reaches the host; the console hears of it once.
    expect(warn.mock.calls).toEqual([['OBSERVABILITY_SQLITE_UNAVAILABLE: write failed: SQLITE_FULL']]);
  } finally { warn.mockRestore(); }
});

it('masks configured secrets in the warning and preserves the original failure for the host', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const secret = 'test-only-credential';
    const onFailure = vi.fn();
    const failures = open({ exactSecrets: [secret], onFailure })[1]!.onFailure!;
    const error = new Error(`write failed: ${secret}`);
    failures({ error } as never);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({ error });
    expect(warn).toHaveBeenCalledExactlyOnceWith('OBSERVABILITY_SQLITE_UNAVAILABLE: write failed: [REDACTED:exact_secret]');
  } finally { warn.mockRestore(); }
});

it('passes the capture policy to the store', () => {
  expect(open({ capture: 'metadata' })[0].capture).toBe('metadata');
  expect(open({ capture: 'full' })[0].capture).toBe('full');
  expect(open({})[0].capture).toBe('metadata');
});

it('opens an app trace in development or by opt-in, defaulting to metadata', () => {
  const app = (development: boolean, options: Parameters<typeof openAppTrace>[1] = {}) => {
    vi.mocked(createSqliteTraceStore).mockClear();
    const trace = openAppTrace({ appName: 'test', dataDir: '.', development }, options);
    return { off: isNoopObservabilityPort(trace.port), capture: vi.mocked(createSqliteTraceStore).mock.calls[0]?.[0].capture };
  };
  expect(app(true)).toEqual({ off: false, capture: 'metadata' });
  expect(app(true, { capture: 'full' })).toEqual({ off: false, capture: 'full' });
  expect(app(false)).toEqual({ off: true, capture: undefined });
  expect(app(false, { enabled: true })).toEqual({ off: false, capture: 'metadata' });
});

it('keeps 60 days and 250 MiB for an app trace and leaves the local-trace defaults alone', () => {
  const app = (options: Parameters<typeof openAppTrace>[1] = {}) => {
    vi.mocked(createSqliteTraceStore).mockClear();
    openAppTrace({ appName: 'test', dataDir: '.', development: true }, options);
    return vi.mocked(createSqliteTraceStore).mock.calls[0]![0].retention;
  };
  expect(app()).toEqual({ maxAgeMs: 5_184_000_000, maxBytes: 262_144_000 });
  expect(app({ retention: { maxBytes: 1_048_576 } })).toEqual({ maxAgeMs: 5_184_000_000, maxBytes: 1_048_576 });
  expect(open({})[0].retention).toEqual({ maxAgeMs: 604_800_000, maxBytes: 52_428_800 });
});

it('records a launch only when given the app version', () => {
  expect(open({})[1]).not.toHaveProperty('launch');
  expect(open({ appVersion: '1.2.3' })[1]).toMatchObject({ launch: { appVersion: '1.2.3' } });
});

it('passes errorText and the home folder to the store, and leaves errorText out when not given', () => {
  expect(open({})[0]).not.toHaveProperty('errorText');
  expect(open({ errorText: 'type', homeDir: '/srv/people/dana' })[0]).toMatchObject({ errorText: 'type', homeDir: '/srv/people/dana' });
});

it('passes exact secrets, the app folder and minified origins to the store', () => {
  expect(open({})[0]).not.toHaveProperty('exactSecrets');
  expect(open({ exactSecrets: ['orchid-lantern'], appRoot: '/srv/app', minifiedOrigins: ['page'] })[0])
    .toMatchObject({ exactSecrets: ['orchid-lantern'], appRoot: '/srv/app', minifiedOrigins: ['page'] });
});
