import { createRequire } from 'node:module';
import { createWorkbookSqliteAnalysis } from '@jini-ai/office/spreadsheets/sqlite';
import { expect, it, vi } from 'vitest';

vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof import('node:module')>();
  return { ...actual, createRequire: vi.fn(actual.createRequire) };
});

const table = {
  columns: [{ name: 'item "name"', type: 'VARCHAR' as const }, { name: 'active', type: 'BOOLEAN' as const }],
  rows: [['b', true], ['a', true], ['hidden', false]],
};

it('queries a real in-memory worksheet with quoted identifiers, booleans, and the caller limit', async () => {
  const engine = createWorkbookSqliteAnalysis();
  await expect(engine.query({
    table, sql: 'SELECT "item ""name""" AS name, active FROM sheet WHERE active ORDER BY name',
    limit: 1, signal: new AbortController().signal,
  })).resolves.toEqual({ columns: ['name', 'active'], rows: [['a', true]], truncated: true });
});

it('names the optional package when it cannot be resolved', async () => {
  vi.mocked(createRequire).mockImplementationOnce(() => {
    throw Object.assign(new Error('Cannot find module better-sqlite3'), { code: 'MODULE_NOT_FOUND' });
  });
  await expect(createWorkbookSqliteAnalysis().query({
    table, sql: 'SELECT * FROM sheet', limit: Infinity, signal: new AbortController().signal,
  })).rejects.toMatchObject({
    code: 'missing-better-sqlite3',
    message: 'Install better-sqlite3 to enable SQLite spreadsheet queries.',
  });
});
