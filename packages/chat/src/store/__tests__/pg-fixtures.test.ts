import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import * as pglite from '@jini-ai/db/kernel/pglite';
import * as postgres from '@jini-ai/db/kernel/postgres';
import * as owners from '@jini-ai/db/pglite';
import type { FixtureDatabase } from './fixtures.js';
import { pgliteFixture, pgliteSocketFixture, postgresFixture, twoPostgresConnections } from './pg-fixtures.js';

const require = createRequire(new URL('../../../../db/package.json', import.meta.url));
const pg = require('pg') as Parameters<typeof postgres.openPostgresKernel>[0]['pg'];
const PGlite = require('@electric-sql/pglite').PGlite as Parameters<typeof pglite.openPgliteKernel>[0]['PGlite'];
const POSTGRES_URL = 'postgres://fixture:fixture@localhost/jini_chat_test_fixture';
const scope = { scopeId: 'fixture', ownerKind: 'user', ownerId: 'alice' } as const;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

/** Compile real Kysely statements but keep lifecycle tests away from a network/database server.
 * Store correctness is covered separately by the real-driver contract suites. */
function recordingKernel(_required: Record<string, never>, { transport = 'node-postgres' }: { transport?: KyselyKernel<FixtureDatabase>['transport'] } = {}) {
  const base = postgres.openPostgresKernel<FixtureDatabase>({ pg, connectionString: POSTGRES_URL });
  const close = vi.fn(async () => {});
  const kernel = { ...base, transport, close };
  const statements: string[] = [];
  const execute = vi.spyOn(kernel, 'execute').mockImplementation(async statement => {
    const compiled = await base.run(db => statement.compile(db));
    statements.push(compiled.sql);
  });
  const transaction = vi.spyOn(kernel, 'transaction').mockImplementation(async <T>(run: () => Promise<T>): Promise<T> => run());
  return { kernel, execute, transaction, close, statements, dispose: () => base.close() };
}

/** The generic factory must preserve its caller's schema parameter; these kernels only compile SQL. */
function supplyPair({ a, b }: { a: KyselyKernel<FixtureDatabase>; b: KyselyKernel<FixtureDatabase> }) {
  return vi.spyOn(postgres, 'openPostgresKernel')
    .mockReturnValueOnce(a as unknown as KyselyKernel<unknown>)
    .mockReturnValueOnce(b as unknown as KyselyKernel<unknown>);
}

it('requires an explicitly disposable Postgres URL before opening either connection', async () => {
  const open = vi.spyOn(postgres, 'openPostgresKernel');
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', '');
  await expect(postgresFixture()).rejects.toEqual(new Error('Set JINI_CHAT_TEST_POSTGRES_URL to a disposable jini_chat_test_* database; Postgres tests never skip.'));
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', 'postgres://fixture:fixture@localhost/production');
  await expect(twoPostgresConnections()).rejects.toEqual(new Error('Postgres fixture requires a disposable jini_chat_test_* database.'));
  expect(open).not.toHaveBeenCalled();
});

it('creates one private schema and leaves pair connections open until the pair owner closes', async () => {
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', POSTGRES_URL);
  const a = recordingKernel({});
  const b = recordingKernel({});
  const open = supplyPair({ a: a.kernel, b: b.kernel });
  try {
    const pair = await twoPostgresConnections();
    expect(open.mock.calls).toEqual([[{ pg, connectionString: POSTGRES_URL }], [{ pg, connectionString: POSTGRES_URL }]]);
    expect(a.statements[0]).toMatch(/^CREATE SCHEMA "chat_test_[a-f0-9]{32}"$/);
    const schema = a.statements[0]!.slice('CREATE SCHEMA '.length);
    expect(a.statements[1]).toBe(`SET LOCAL search_path TO ${schema}`);
    expect(a.statements).toContain('CREATE TABLE guard (id TEXT PRIMARY KEY, settled INTEGER NOT NULL)');
    expect(a.transaction).toHaveBeenCalledTimes(1);
    expect(b.statements).toEqual([]);
    const queryA = await pair.a.kernel.run(db => db.selectFrom('guard').select('id').compile().sql);
    const queryB = await pair.b.kernel.run(db => db.selectFrom('guard').select('id').compile().sql);
    expect(queryA).toBe(`select "id" from ${schema}."guard"`);
    expect(queryB).toBe(`select "id" from ${schema}."guard"`);
    await pair.a.close();
    await pair.b.close();
    expect(a.close).not.toHaveBeenCalled();
    expect(b.close).not.toHaveBeenCalled();
    await pair.close();
    expect(a.statements.at(-1)).toBe(`DROP SCHEMA ${schema} CASCADE`);
    expect(a.close).toHaveBeenCalledTimes(1);
    expect(b.close).toHaveBeenCalledTimes(1);
  } finally { await Promise.all([a.dispose(), b.dispose()]); }
});

it('the single Postgres fixture owns cleanup of both underlying connections', async () => {
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', POSTGRES_URL);
  const a = recordingKernel({});
  const b = recordingKernel({});
  supplyPair({ a: a.kernel, b: b.kernel });
  try {
    const fixture = await postgresFixture();
    await fixture.close();
    expect(a.statements.at(-1)).toMatch(/^DROP SCHEMA "chat_test_[a-f0-9]{32}" CASCADE$/);
    expect(a.close).toHaveBeenCalledTimes(1);
    expect(b.close).toHaveBeenCalledTimes(1);
  } finally { await Promise.all([a.dispose(), b.dispose()]); }
});

it('closes both Postgres connections and preserves the schema setup failure', async () => {
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', POSTGRES_URL);
  const a = recordingKernel({});
  const b = recordingKernel({});
  supplyPair({ a: a.kernel, b: b.kernel });
  const failure = new Error('schema creation refused');
  a.execute.mockRejectedValueOnce(failure);
  try {
    await expect(twoPostgresConnections()).rejects.toBe(failure);
    expect(a.close).toHaveBeenCalledTimes(1);
    expect(b.close).toHaveBeenCalledTimes(1);
    expect(a.transaction).not.toHaveBeenCalled();
  } finally { await Promise.all([a.dispose(), b.dispose()]); }
});

it('closes both Postgres connections even when dropping the schema rejects', async () => {
  vi.stubEnv('JINI_CHAT_TEST_POSTGRES_URL', POSTGRES_URL);
  const a = recordingKernel({});
  const b = recordingKernel({});
  supplyPair({ a: a.kernel, b: b.kernel });
  try {
    const pair = await twoPostgresConnections();
    const failure = new Error('drop acknowledgement lost');
    a.execute.mockRejectedValueOnce(failure);
    await expect(pair.close()).rejects.toBe(failure);
    expect(a.close).toHaveBeenCalledTimes(1);
    expect(b.close).toHaveBeenCalledTimes(1);
  } finally { await Promise.all([a.dispose(), b.dispose()]); }
});

it('closes a PGlite kernel when fixture schema initialization rejects', async () => {
  const recorded = recordingKernel({}, { transport: 'pglite' });
  const failure = new Error('PGlite DDL refused');
  recorded.execute.mockRejectedValueOnce(failure);
  vi.spyOn(pglite, 'openPgliteKernel').mockReturnValue(recorded.kernel as unknown as KyselyKernel<unknown>);
  try {
    await expect(pgliteFixture()).rejects.toBe(failure);
    expect(recorded.close).toHaveBeenCalledTimes(1);
  } finally { await recorded.dispose(); }
});

it('uses the default clock for real PGlite writes and reads the saved timestamp back', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_900_000_000_123);
  const fixture = await pgliteFixture();
  try {
    const store = fixture.make(scope);
    const saved = await store.create({ id: 'clock-default', title: 'Pinned time' });
    expect(saved.createdAt).toBe(1_900_000_000_123);
    expect((await store.get({ id: 'clock-default' }))?.createdAt).toBe(1_900_000_000_123);
  } finally { await fixture.close(); }
});

it('closes the socket kernel and owner and removes scratch files when socket fixture setup fails', async () => {
  const recorded = recordingKernel({}, { transport: 'pglite-socket' });
  const failure = new Error('socket schema refused');
  recorded.execute.mockRejectedValueOnce(failure);
  const close = vi.fn(async () => {});
  const owner: owners.PgliteOwner = {
    socketPath: '/fixture/.s.PGSQL.5432', socketDir: '/fixture', close,
    runExclusive: async () => { throw new Error('fixture setup must use the socket kernel'); },
  };
  const start = vi.spyOn(owners, 'startPgliteOwner').mockResolvedValue(owner);
  const open = vi.spyOn(postgres, 'openPgliteSocketKernel').mockReturnValue(recorded.kernel as unknown as KyselyKernel<unknown>);
  try {
    await expect(pgliteSocketFixture()).rejects.toBe(failure);
    expect(start).toHaveBeenCalledTimes(1);
    const input = start.mock.calls[0]![0];
    const scratch = dirname(input.dataDir);
    expect(input).toEqual({ PGlite, dataDir: join(scratch, 'data'), lockFileName: 'chat-test.lock', runDirName: 'chat-test' });
    expect(start.mock.calls[0]![1]).toEqual({ socketDir: join(scratch, 'sock') });
    expect(open.mock.calls).toEqual([[{ pg, socketPath: '/fixture/.s.PGSQL.5432' }]]);
    expect(recorded.close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(existsSync(scratch)).toBe(false);
  } finally { await recorded.dispose(); }
});
