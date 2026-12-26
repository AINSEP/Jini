import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import { TRUST_MIGRATION } from './trust.js';
import { FIELD_MIGRATION, FIELD_SEARCH_TEXT } from './field-store.js';

type MigrationDb = Pick<SqliteSyncClient, 'exec' | 'prepare' | 'transaction'>;

const RECORDS = `
  CREATE TABLE mem_records (
    record_key INTEGER PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('note', 'procedure', 'chat')),
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    tags TEXT NOT NULL CHECK (json_valid(tags) AND json_type(tags) = 'array'),
    aliases TEXT NOT NULL DEFAULT '[]',
    app_id TEXT,
    user_id TEXT,
    visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('private', 'shared')),
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    body TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'note',
    when_to_use TEXT NOT NULL DEFAULT '',
    steps TEXT NOT NULL DEFAULT '',
    watch_for TEXT NOT NULL DEFAULT '',
    last_used_at INTEGER,
    UNIQUE(type, id),
    CHECK (visibility = 'shared' OR user_id IS NOT NULL)
  );
  CREATE INDEX mem_records_active ON mem_records(updated_at DESC, type, id) WHERE deleted_at IS NULL;
  CREATE INDEX mem_records_trash ON mem_records(updated_at DESC, type, id) WHERE deleted_at IS NOT NULL;
  CREATE VIRTUAL TABLE mem_search USING fts5(type UNINDEXED, title, body, tags, aliases, tokenize='porter unicode61 remove_diacritics 2');
`;

function insertIndex(fields = false): string {
  const names = "(SELECT group_concat(value, ' ') FROM json_each(new.aliases))";
  const aliases = fields ? `trim(COALESCE(${names}, '') || ' ' || new.search_fields)` : names;
  return `
    INSERT INTO mem_search(rowid, type, title, body, tags, aliases)
    SELECT new.record_key, new.type, new.title,
      CASE WHEN new.type = 'procedure' THEN new.when_to_use || char(10) || new.steps || char(10) || new.watch_for ELSE new.body END,
      (SELECT group_concat(value, ' ') FROM json_each(new.tags)), ${aliases};
  `;
}

function triggers(fields = false): string {
  const insert = insertIndex(fields);
  const changed = fields ? ', search_fields' : '';
  return `
    CREATE TRIGGER mem_records_insert AFTER INSERT ON mem_records BEGIN ${insert} END;
    CREATE TRIGGER mem_records_delete AFTER DELETE ON mem_records BEGIN
      DELETE FROM mem_search WHERE rowid = old.record_key;
    END;
    CREATE TRIGGER mem_records_update AFTER UPDATE OF record_key, type, title, body, tags, aliases,
      when_to_use, steps, watch_for, deleted_at${changed} ON mem_records
    BEGIN
      DELETE FROM mem_search WHERE rowid = old.record_key;
      ${insert}
    END;
  `;
}

const DROP_TRIGGERS = `
  DROP TRIGGER mem_records_insert;
  DROP TRIGGER mem_records_delete;
  DROP TRIGGER mem_records_update;
`;

const LEGACY_SHARED = 'id, title, tags, app_id, created_by, created_at, updated_at, deleted_at';
const LEGACY = [
  { type: 'note', table: 'notes', fields: 'body, kind' },
  { type: 'procedure', table: 'procedures', fields: 'when_to_use, steps, watch_for, last_used_at' },
] as const;

function migrateLegacy(db: MigrationDb): void {
  for (const { type, table, fields } of LEGACY) {
    // The old index trigger identifies the pre-ledger memory table. The host may have its own notes table.
    const owned = db.prepare<[string, string], { name: string }>(
      "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name = ? AND tbl_name = ?",
    ).get(`${table}_fts_insert`, table);
    if (!owned) continue;
    db.exec(`
      INSERT INTO mem_records(type, ${LEGACY_SHARED}, ${fields})
      SELECT '${type}', ${LEGACY_SHARED}, ${fields} FROM ${table};
      DROP TABLE ${table};
      DROP TABLE ${table}_fts;
    `);
  }
}

type Migration = { readonly id: number; readonly run: (db: MigrationDb) => void };

export function runMemoryMigrations(db: MigrationDb, migrations: readonly Migration[]): void {
  db.transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS mem_migrations(id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    const applied = db.prepare<[number], { id: number }>('SELECT id FROM mem_migrations WHERE id = ?');
    const mark = db.prepare<[number, number]>('INSERT INTO mem_migrations(id, applied_at) VALUES(?, ?)');
    for (const migration of migrations) {
      if (applied.get(migration.id)) continue;
      migration.run(db);
      mark.run(migration.id, Date.now());
    }
  }).immediate();
}

/** Keep the host's version and transaction intact when mounting memory. */
export function migrateMemory(db: MigrationDb): void {
  runMemoryMigrations(db, [{
    id: 1,
    run(connection) {
      connection.exec(RECORDS + triggers());
      migrateLegacy(connection);
    },
  }, FIELD_MIGRATION, TRUST_MIGRATION, {
    id: 7,
    run(connection) {
      connection.exec(`
        ${DROP_TRIGGERS}
        ${triggers()}
        ${insertIndex().replaceAll('new.', 'n.').trimEnd().slice(0, -1)}
        FROM mem_records n WHERE n.deleted_at IS NOT NULL
          AND n.record_key NOT IN (SELECT rowid FROM mem_search);
      `);
    },
  }, {
    id: 8,
    run(connection) {
      connection.exec(`
        ALTER TABLE mem_records ADD COLUMN search_fields TEXT NOT NULL DEFAULT '';
        ${DROP_TRIGGERS}
        ${triggers(true)}
        UPDATE mem_records SET search_fields = ${FIELD_SEARCH_TEXT}
          WHERE record_key IN (SELECT record_key FROM mem_field_values);
      `);
    },
  }]);
}
