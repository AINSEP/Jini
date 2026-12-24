import type { SqliteTraceDatabase, SqlValue } from './contract.js';

const BATCH_SIZE = 100;

/** Table and predicate come from the trace schema. Each SQLite write visits one batch of row IDs. */
export async function deleteBatches(db: SqliteTraceDatabase, { table, where = '1', params = [] }: {
  table: string; where?: string; params?: readonly SqlValue[];
}, keepGoing: () => boolean = () => true): Promise<number> {
  let removed = 0;
  while (keepGoing()) {
    const count = await db.run({
      sql: `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ?)`,
      params: [...params, BATCH_SIZE],
    });
    removed += count;
    if (count < BATCH_SIZE) break;
  }
  return removed;
}
