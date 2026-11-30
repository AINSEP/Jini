import { notesSqlEntriesMigration } from './0001_notes_sql_entries.ts';

/** Notes owns this history independently of the CMS and plugin-data-module ledgers. */
export const NOTES_MIGRATIONS_LEDGER = 'notes_migrations';
export const notesMigrations = [notesSqlEntriesMigration] as const;
