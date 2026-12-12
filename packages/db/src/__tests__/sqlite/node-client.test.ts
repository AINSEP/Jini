import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { openNodeSqliteClient as open } from '../../kernel/sqlite/node-client.js';
import { NodeSqliteUnavailableError } from '../../sqlite/node-sqlite.js';

function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), 'node-client-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'test #%.db');
}

it('preserves UNIQUE error detail and extended code', () => {
  const db = open(':memory:');
  onTestFinished(() => db.close());
  db.exec('CREATE TABLE t(i UNIQUE); INSERT INTO t VALUES(1)');
  expect(() => db.exec('INSERT INTO t VALUES(1)')).toThrow(expect.objectContaining({
    name: 'SqliteError', code: 'SQLITE_CONSTRAINT_UNIQUE', message: 'UNIQUE constraint failed: t.i',
  }));
});

it('refuses readonly writes', () => {
  const file = tempFile();
  open(file).close();
  const db = open(file, { readonly: true });
  onTestFinished(() => db.close());
  expect(() => db.exec('CREATE TABLE t(i)')).toThrow(expect.objectContaining({ code: 'SQLITE_READONLY' }));
});

it('requires an existing file without creating it', () => {
  const file = tempFile();
  const existing = () => open(file, { fileMustExist: true });
  expect(existing).toThrow(expect.objectContaining({ code: 'SQLITE_CANTOPEN' }));
  expect(existsSync(file)).toBe(false);
  open(file).close();
  const db = existing();
  expect(db.name).toBe(file);
  expect(db.open).toBe(true);
  db.close();
  expect(db.open).toBe(false);
});

it('rejects readonly memory', () => {
  expect(() => open(':memory:', { readonly: true })).toThrow(TypeError);
});

it('reports a missing builtin with the shared error', () => {
  const probe = vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined);
  onTestFinished(() => { probe.mockRestore(); });
  expect(() => open(':memory:')).toThrow(NodeSqliteUnavailableError);
  expect(probe).toHaveBeenCalledExactlyOnceWith('node:sqlite');
});
