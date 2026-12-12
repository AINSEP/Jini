import { createRequire } from 'node:module';
import type { SqliteTraceDatabase } from '../contract.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

export function openTestTraceDatabase(path = ':memory:') {
  const sqlite = new DatabaseSync(path);
  const db: SqliteTraceDatabase = {
    exec: ({ sql }) => { sqlite.exec(sql); },
    run: ({ sql, params = [] }) => Number(sqlite.prepare(sql).run(...params).changes),
    query: ({ sql, params = [] }) => sqlite.prepare(sql).all(...params),
    async transaction({ work }) {
      sqlite.exec('BEGIN');
      try {
        const result = await work();
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => { if (sqlite.isOpen) sqlite.close(); },
  };
  return { db, [Symbol.dispose]: () => { db.close({}); } };
}
