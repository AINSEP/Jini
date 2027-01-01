import { DatabaseSync } from 'node:sqlite';
import type { readTraceMemory } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';

type TraceQuery = Parameters<typeof readTraceMemory>[0]['db'];

export interface TraceDatabase extends TraceQuery {
  exec(input: { readonly sql: string }): void;
  run(input: Parameters<TraceQuery['query']>[0]): number;
  transaction<T>(input: { readonly work: () => T | Promise<T> }): Promise<T>;
  close(): void;
}

/** A real in-memory database, opened the way a host's driver would. */
export function openTestTraceDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  const db: TraceDatabase = {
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
    // The test host owns the connection. Closing an individual provider only ends its lease.
    close: () => {},
  };
  return { db, [Symbol.dispose]: () => { sqlite.close(); } };
}
