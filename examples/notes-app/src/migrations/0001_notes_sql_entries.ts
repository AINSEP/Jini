import type { MigrationStep } from '@jini-ai/core/contracts/storage';
import { tableExists, type KyselyKernel } from '@jini-ai/db/kernel';
import { executeDdl } from '@jini-ai/db/migrate';

// Frozen after shipping. The pin hashes this entire file with the checksum value replaced by <sha256>.
// Keep the old table as a recovery snapshot; only notes_entries receives writes after this migration.
const schema = `
CREATE TABLE notes_entries (
  id TEXT PRIMARY KEY NOT NULL, workspace_id TEXT NOT NULL, type TEXT NOT NULL,
  slug TEXT NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL, body_json TEXT,
  fields_json TEXT NOT NULL, published_at TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, version INTEGER NOT NULL, deleted_at TEXT
);
CREATE UNIQUE INDEX notes_entries_slug ON notes_entries (workspace_id, type, slug);
CREATE INDEX notes_entries_workspace ON notes_entries (workspace_id, type);
CREATE TABLE notes_entry_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, entry_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL, op TEXT NOT NULL, state_json TEXT NOT NULL,
  actor_id TEXT NOT NULL, delegated_by_workspace_id TEXT, delegated_by_id TEXT,
  recorded_at TEXT NOT NULL
);
CREATE INDEX notes_entry_revisions_entry ON notes_entry_revisions (workspace_id, entry_id, seq);
`;

// The JSON arrow preserves JSON scalars (false stays false) as well as objects and arrays.
// INSERT has no conflict suppression: malformed or conflicting data must roll the whole step back.
const copyLegacy = `
INSERT INTO notes_entries (
  id, workspace_id, type, slug, status, title, body_json, fields_json,
  published_at, created_at, updated_at, version
)
SELECT
  json_extract(record_json, '$.id'), json_extract(record_json, '$.workspaceId'),
  json_extract(record_json, '$.type'), json_extract(record_json, '$.slug'),
  json_extract(record_json, '$.status'), json_extract(record_json, '$.title'),
  record_json -> '$.bodyJson', record_json -> '$.fieldsJson',
  json_extract(record_json, '$.publishedAt'), json_extract(record_json, '$.createdAt'),
  json_extract(record_json, '$.updatedAt'), json_extract(record_json, '$.version')
FROM p_notes_app__entries;
`;

export const notesSqlEntriesMigration: MigrationStep<KyselyKernel<unknown>> = {
  id: '0001_notes_sql_entries',
  checksum: 'e22d5303f3ebe77c591d5b11b4849434c145f2d5053fed73840b124e0339616f',
  async up(kernel) {
    await executeDdl({ kernel, ddl: schema });
    if (!await tableExists({ kernel, table: 'p_notes_app__entries' })) return;
    try {
      await executeDdl({ kernel, ddl: copyLegacy });
    } catch (cause) {
      // Do not echo note contents or SQLite's constraint details into startup diagnostics.
      throw new Error('Notes migration 0001_notes_sql_entries could not copy the legacy entries. No entries were changed. Repair the legacy data and restart; a backup is stored beside the database.', { cause });
    }
    // The old adapter discarded revisions; migration must not invent an actor or historical state.
  },
};
