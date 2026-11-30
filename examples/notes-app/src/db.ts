/** @file SQLite host setup: apply Notes' versioned schema before binding the public CMS repositories. */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { openSqliteConnection } from '@jini-ai/db/sqlite';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { migrate } from '@jini-ai/db/migrate';
import { createFormsTables } from '@jini-ai/cms/forms/sql';
import { NOTES_MIGRATIONS_LEDGER, notesMigrations } from './migrations/index.ts';

export const FORMS_TABLES = { definitions: 'form_definitions', submissions: 'form_submissions' } as const;
export const NOTES_TABLE = 'notes_entries';
export const NOTES_TABLES = { entries: NOTES_TABLE, revisions: 'notes_entry_revisions' } as const;

export async function openAppDatabase({ filePath }: { filePath: string }, _optional: Record<string, never> = {}) {
  mkdirSync(dirname(filePath), { recursive: true });
  const connection = openSqliteConnection({ filePath, open: ({ filePath: path }) => new Database(path) });
  // Each public repository owns its table view; the host shares the same kernel and transaction identity.
  const kernel = sqliteKernel<unknown>({ source: connection });
  try {
    await kernel.ready;
    await migrate({ kernel, steps: notesMigrations, ledgerTable: NOTES_MIGRATIONS_LEDGER }, {
      // Run before forms bootstrap so the copy contains exactly the pre-upgrade database.
      backupPath: `${filePath}.before-notes-sql.sqlite`, appName: 'Notes',
    });
    await createFormsTables({ kernel, tables: FORMS_TABLES });
    return { kernel, close: () => connection.close() };
  } catch (error) {
    connection.close();
    throw error;
  }
}

export type AppKernel = Awaited<ReturnType<typeof openAppDatabase>>['kernel'];
