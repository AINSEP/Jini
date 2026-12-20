/**
 * Guards the `./db/sqlite` public surface — the driver counterpart to the `db/core` barrel test.
 *
 * The exact-export assertion is load-bearing beyond catching typos: it is what would fail if
 * someone re-introduced an eagerly loaded ORM helper here. Connection helpers keep structural
 * shapes across package boundaries, since ORM classes' private/protected members make separately
 * installed copies incompatible (see `open.ts`); the opt-in transaction facade uses a supplied
 * kernel without loading Kysely, preserving connection-only imports without that optional peer.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import * as sqlite from '../../sqlite/index.js';

describe('@jini-ai/db/sqlite barrel', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'jini-infra-barrel-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('exports exactly the runtime surface it promises', () => {
    // 2375af6 added the backup-policy exports (free-space check + newest-five copy retention);
    // moves/w1-batch1 added the stopped-database admission trio (assertSqliteStopped,
    // checkpointStoppedSqliteWal, inspectStoppedSqlite) from sqlite/stopped.ts.
    // P11 ST-7a added the stopped-site compaction pair (convertToIncrementalVacuum, incrementalVacuumStep)
    // with its recovery-copy naming and owner-facing messages, from sqlite/compaction.ts. It ships no
    // filesystem default: the host injects the SqliteCompactionFs port.
    // The Node overload adds a typed unavailable error, with no builtin loaded on import.
    expect(Object.keys(sqlite).sort()).toEqual(['COMPACTION_MESSAGES', 'DATABASE_COPY_RETENTION', 'DEFAULT_PRAGMAS', 'DatabaseDiskSpaceError', 'NodeSqliteUnavailableError', 'SqliteClientError', 'SqliteDbOpsAdapter', 'acquireSqliteLock', 'assertDatabaseCopySpace', 'assertSqliteStopped', 'checkpointStoppedSqliteWal', 'compactionRecoveryCopyPath', 'convertToIncrementalVacuum', 'createCheckedSqliteClient', 'createCopyCoordinator', 'incrementalVacuumStep', 'inspectSqliteDatabase', 'inspectStoppedSqlite', 'listMigrationCopies', 'openNodeSqlite', 'openSqliteConnection', 'pruneDatabaseCopies', 'pruneMigrationCopies', 'quickCheckSqliteCopy', 'selectDatabaseCopiesToPrune', 'verifySqliteIntegrity', 'withSqliteTransaction']);
  });

  it('re-exports a working connection opener', () => {
    const conn = sqlite.openSqliteConnection({ open: ({ filePath }, o) => new Database(filePath, o), filePath: ':memory:' });
    expect(conn.open).toBe(true);
    expect(sqlite.DEFAULT_PRAGMAS).toContain('journal_mode = WAL');
  });

  it('applies the default pragmas, with WAL as the one that actually changes behaviour', () => {
    const conn = sqlite.openSqliteConnection({ open: ({ filePath }, o) => new Database(filePath, o), filePath: join(dir, 'x.db') });
    expect(conn.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(conn.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('lets a caller REPLACE the defaults rather than extend them', () => {
    const conn = sqlite.openSqliteConnection({ open: ({ filePath }, o) => new Database(filePath, o), filePath: join(dir, 'y.db') }, { pragmas: ['cache_size = -4000'] });
    expect(conn.pragma('cache_size', { simple: true })).toBe(-4000);
    // journal_mode is the only usable probe: better-sqlite3 already sets foreign_keys=1 and
    // busy_timeout=5000 itself, so both read the "expected" value whether or not our list ran.
    expect(conn.pragma('journal_mode', { simple: true })).toBe('delete');
  });

  it('runs the recovery hook against the path BEFORE opening its own connection', () => {
    const calls: string[] = [];
    const filePath = join(dir, 'z.db');
    sqlite.openSqliteConnection({ open: ({ filePath }, o) => new Database(filePath, o), filePath }, { recover: ({ filePath }) => calls.push(filePath) });
    expect(calls).toEqual([filePath]);
  });

  it('opens cleanly with no hook supplied', () => {
    expect(() => sqlite.openSqliteConnection({ open: ({ filePath }, o) => new Database(filePath, o), filePath: ':memory:' })).not.toThrow();
  });
});
