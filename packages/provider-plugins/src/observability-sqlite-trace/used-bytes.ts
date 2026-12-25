/** @file How much of a SQLite database is in use: what retention holds against its budget, and what the
 * storage growth warning can watch for any of the app's databases. */
import type { StorageProbe } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceDatabase } from './contract.js';

type Queried = Pick<SqliteTraceDatabase, 'query'>;

/** Bytes of the pages in use. Freed pages stay in the file and are not counted. */
export async function sqliteUsedBytes({ db }: { db: Queried }): Promise<number> {
  const [pages] = await db.query({
    sql: `SELECT (page_count - freelist_count) * page_size AS bytes
      FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()`,
  });
  return Number(pages?.bytes);
}

/** A storage probe over SQLite databases, each under the label a warning names it by. */
export function createSqliteStorageProbe(
  { databases }: { databases: readonly { readonly name: string; readonly db: Queried }[] },
): StorageProbe {
  return {
    read: () => Promise.all(databases.map(async ({ name, db }) => ({ name, bytes: await sqliteUsedBytes({ db }) }))),
  };
}
