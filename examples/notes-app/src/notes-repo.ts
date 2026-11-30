/** @file Host wiring for the public entry repository; SQL, revision writes and concurrency belong to Jini. */
import { SqlEntryRepo } from '@jini-ai/cms/entries/sql';
import { jsonScalarEquals, jsonSortKey } from '@jini-ai/db/kernel';
import { NOTES_TABLES, type AppKernel } from './db.ts';

export function createSqlEntryRepo({ kernel }: { kernel: AppKernel }, _optional: Record<string, never> = {}): SqlEntryRepo {
  return new SqlEntryRepo({
    kernel,
    tables: NOTES_TABLES,
    json: {
      scalarEquals: ({ column, path, value }) => jsonScalarEquals({ dialect: kernel.dialect, column, path, value }),
      sortKey: ({ column, path }) => jsonSortKey({ dialect: kernel.dialect, column, path }),
    },
    // Notes derives no cached state from entries; there is nothing to invalidate after a write.
    onWriteSettled: () => {},
  });
}
