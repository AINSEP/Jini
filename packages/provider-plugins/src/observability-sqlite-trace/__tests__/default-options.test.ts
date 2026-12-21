import { expect, it, vi } from 'vitest';
import { openDefaultLocalTrace } from '../default.js';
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
