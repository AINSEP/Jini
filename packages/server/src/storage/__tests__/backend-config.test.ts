import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveSqliteBackendConfig, SqliteBackendConfigError } from '../backend-config.js';

afterEach(() => { vi.unstubAllEnvs(); });

describe('backend configuration validation', () => {
  const postgresEnv = {
    JINI_SQLITE_BACKEND: 'postgres', JINI_PG_HOST: 'db.internal',
    JINI_PG_DATABASE: 'workspace', JINI_PG_USER: 'engine',
  };

  it.each([
    { key: 'JINI_PG_HOST', value: undefined },
    { key: 'JINI_PG_HOST', value: '' },
    { key: 'JINI_PG_DATABASE', value: undefined },
    { key: 'JINI_PG_DATABASE', value: '' },
    { key: 'JINI_PG_USER', value: undefined },
    { key: 'JINI_PG_USER', value: '' },
  ])('rejects Postgres when $key is $value', ({ key, value }) => {
    const resolve = () => resolveSqliteBackendConfig({}, { env: { ...postgresEnv, [key]: value } });
    expect(resolve).toThrow(SqliteBackendConfigError);
    expect(resolve).toThrow(
      'JINI_SQLITE_BACKEND=postgres requires JINI_PG_HOST, JINI_PG_DATABASE, JINI_PG_USER. ' +
      'JINI_PG_PORT defaults to 5432; JINI_PG_SSL_MODE defaults to "require".',
    );
  });

  it.each(['', '   ', ' SQLiTE '])('selects SQLite for backend %j without requiring Postgres fields', (backend) => {
    expect(resolveSqliteBackendConfig({}, { env: { JINI_SQLITE_BACKEND: backend } })).toEqual({ kind: 'sqlite' });
  });

  it.each([
    { backend: 'mysql', normalized: 'mysql' },
    { backend: ' POSTGRESQL ', normalized: 'postgresql' },
  ])('rejects unsupported backend $backend with its normalized value', ({ backend, normalized }) => {
    const resolve = () => resolveSqliteBackendConfig({}, { env: { JINI_SQLITE_BACKEND: backend } });
    expect(resolve).toThrow(SqliteBackendConfigError);
    expect(resolve).toThrow(`unknown JINI_SQLITE_BACKEND value '${normalized}'. Accepted: 'sqlite' (default), 'postgres'.`);
  });

  it.each([
    { mode: ' DISABLE ', sslMode: 'disable', port: '1', expectedPort: 1 },
    { mode: ' REQUIRE ', sslMode: 'require', port: ' 6432 ', expectedPort: 6432 },
    { mode: ' VERIFY-FULL ', sslMode: 'verify-full', port: '65535', expectedPort: 65535 },
  ])('preserves explicit Postgres settings with SSL $mode and port $port', ({ mode, sslMode, port, expectedPort }) => {
    expect(resolveSqliteBackendConfig({}, { env: {
      ...postgresEnv, JINI_SQLITE_BACKEND: ' POSTGRES ', JINI_PG_SSL_MODE: mode, JINI_PG_PORT: port,
    } })).toEqual({
      kind: 'postgres', postgres: {
        host: 'db.internal', database: 'workspace', user: 'engine', port: expectedPort, sslMode,
      },
    });
  });

  it('reads process environment when options or the env port are omitted, and honors an explicit env map', () => {
    vi.stubEnv('JINI_SQLITE_BACKEND', ' POSTGRES ');
    vi.stubEnv('JINI_PG_HOST', 'process-db.internal');
    vi.stubEnv('JINI_PG_DATABASE', 'process-workspace');
    vi.stubEnv('JINI_PG_USER', 'process-engine');
    vi.stubEnv('JINI_PG_PORT', '6543');
    vi.stubEnv('JINI_PG_SSL_MODE', 'verify-full');
    const expected = {
      kind: 'postgres', postgres: {
        host: 'process-db.internal', database: 'process-workspace', user: 'process-engine',
        port: 6543, sslMode: 'verify-full',
      },
    };
    expect(resolveSqliteBackendConfig({})).toEqual(expected);
    expect(resolveSqliteBackendConfig({}, {})).toEqual(expected);
    expect(resolveSqliteBackendConfig({}, { env: {} })).toEqual({ kind: 'sqlite' });
  });
});
