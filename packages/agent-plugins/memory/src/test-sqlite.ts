import { createRequire } from 'node:module';
import type { MemorySqliteDb } from './sqlite.js';

export interface TestSqlite extends MemorySqliteDb {
  readonly inTransaction: boolean;
  close(): void;
  pragma(source: string, options?: { simple?: boolean }): unknown;
}

const Database = createRequire(import.meta.url)('better-sqlite3') as new (filename: string) => TestSqlite;
export const openTestSqlite = (filename: string): TestSqlite => new Database(filename);
