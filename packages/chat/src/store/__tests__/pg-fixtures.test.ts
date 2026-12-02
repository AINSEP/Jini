import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import * as pglitePort from '@jini-ai/db/kernel/pglite';
import * as postgresPort from '@jini-ai/db/kernel/postgres';
import * as ownerPort from '@jini-ai/db/pglite';
import { pgliteFixture, pgliteSocketFixture, postgresFixture, twoPostgresConnections } from './pg-fixtures.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  try { for (const dispose of cleanup.splice(0).reverse()) await dispose(); }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); }
});

/** Keep failure-path assertions observable, then release resources if a regression skipped close. */
function trackClose({ target, cleanup }: { target: { close(): Promise<void> }; cleanup: Array<() => Promise<void>> }): unknown[][] {
  const close = target.close.bind(target);
  const spy = vi.spyOn(target, 'close');
  cleanup.push(async () => { if (spy.mock.calls.length === 0) await close(); });
  return spy.mock.calls;
}

it.each([
  ['single fixture', postgresFixture], ['two connections', twoPostgresConnections],
] as const)('%s refuses an absent disposable database URL before connecting', async (_label, open) => {
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', undefined);
  await expect(open()).rejects.toMatchObject({ name: 'Error', message: 'Set JINI_CHAT_TEST_POSTGRES_URL to a disposable jini_chat_test_* database; Postgres tests never skip.' });
});

it.each([
  'postgres://user:password@127.0.0.1/production',
  'postgres://user:password@127.0.0.1/prefix_jini_chat_test_db',
  'postgres://user:password@127.0.0.1/jini_chat_test',
  'postgres://user:password@127.0.0.1/',
])('refuses nondisposable database %s before connecting', async url => {
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', url);
  await expect(postgresFixture()).rejects.toMatchObject({ name: 'Error', message: 'Postgres fixture requires a disposable jini_chat_test_* database.' });
});

it('closes the real PGlite kernel and rethrows the original schema initialization error', async () => {
  const failure = new Error('fixture schema rejected');
  const open = pglitePort.openPgliteKernel;
  const closes: unknown[][][] = [];
  vi.spyOn(pglitePort, 'openPgliteKernel').mockImplementationOnce(<DB>(required: Parameters<typeof open>[0]) => {
    const kernel = open<DB>(required);
    vi.spyOn(kernel, 'execute').mockRejectedValueOnce(failure);
    closes.push(trackClose({ target: kernel, cleanup }));
    return kernel;
  });
  await expect(pgliteFixture()).rejects.toBe(failure);
  expect(closes).toEqual([[[]]]);
});

it('closes both Postgres pools when initial schema creation fails before any connection is opened', async () => {
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', 'postgres://user:password@127.0.0.1/jini_chat_test_fixture');
  const failure = new Error('create schema refused');
  const open = postgresPort.openPostgresKernel;
  const closes: unknown[][][] = [];
  // The real opener creates lazy pools. Reject the first execute at the kernel port so this
  // lifecycle test never opens a network connection or needs a disposable Postgres service.
  vi.spyOn(postgresPort, 'openPostgresKernel').mockImplementation(<DB>(required: Parameters<typeof open>[0]) => {
    const kernel = open<DB>(required);
    vi.spyOn(kernel, 'execute').mockRejectedValueOnce(failure);
    closes.push(trackClose({ target: kernel, cleanup }));
    return kernel;
  });
  await expect(twoPostgresConnections()).rejects.toBe(failure);
  expect(closes).toEqual([[[]], [[]]]);
});

it('closes the socket kernel and owner and removes the disposable directory after schema failure', async () => {
  const failure = new Error('socket schema refused');
  const open = postgresPort.openPgliteSocketKernel;
  const start = ownerPort.startPgliteOwner;
  const closes: unknown[][][] = [];
  let directory = '';
  vi.spyOn(ownerPort, 'startPgliteOwner').mockImplementationOnce(async (...args) => {
    directory = dirname(args[0].dataDir);
    cleanup.push(async () => { rmSync(directory, { recursive: true, force: true }); });
    const owner = await start(...args);
    closes.push(trackClose({ target: owner, cleanup }));
    return owner;
  });
  vi.spyOn(postgresPort, 'openPgliteSocketKernel').mockImplementationOnce(<DB>(required: Parameters<typeof open>[0]) => {
    const kernel = open<DB>(required);
    vi.spyOn(kernel, 'execute').mockRejectedValueOnce(failure);
    closes.push(trackClose({ target: kernel, cleanup }));
    return kernel;
  });
  await expect(pgliteSocketFixture()).rejects.toBe(failure);
  expect(closes).toEqual([[[]], [[]]]);
  expect(directory).not.toBe('');
  expect(existsSync(directory)).toBe(false);
});
