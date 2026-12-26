import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';

export const TABLES = {
  note: {
    table: 'notes',
    fields: ['body', 'kind'],
    searchColumns: ['title', 'body', 'tags'],
    weights: '8, 1, 4',
  },
  procedure: {
    table: 'procedures',
    fields: ['when_to_use', 'steps', 'watch_for'],
    searchColumns: ['title', 'when_to_use', 'steps', 'watch_for', 'tags'],
    weights: '8, 1, 1, 1, 4',
  },
} as const;

const COMMON_COLUMNS = `
  id TEXT NOT NULL PRIMARY KEY,
  title TEXT NOT NULL,
  tags TEXT NOT NULL CHECK (json_valid(tags) AND json_type(tags) = 'array'),
  app_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
`;

const NOTE_COLUMNS = `
  body TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('preference', 'location', 'note'))
`;

const PROCEDURE_COLUMNS = `
  when_to_use TEXT NOT NULL,
  steps TEXT NOT NULL,
  watch_for TEXT NOT NULL,
  last_used_at INTEGER
`;

function indexSchema({ table, searchColumns }: typeof TABLES[keyof typeof TABLES]): string {
  const index = `${table}_fts`;
  const columns = searchColumns.join(', ');
  // Flatten JSON tags as text for the tokenizer so JSON escapes never become search terms.
  const values = searchColumns.map(column => column === 'tags'
    ? "(SELECT group_concat(value, ' ') FROM json_each(new.tags))"
    : `new.${column}`).join(', ');
  const insert = `INSERT INTO ${index}(rowid, ${columns})
    SELECT new.rowid, ${values} WHERE new.deleted_at IS NULL;`;
  return `
    CREATE INDEX IF NOT EXISTS ${table}_active ON ${table}(updated_at DESC, id) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS ${table}_trash ON ${table}(updated_at DESC, id) WHERE deleted_at IS NOT NULL;
    CREATE VIRTUAL TABLE IF NOT EXISTS ${index} USING fts5(${columns}, tokenize='porter unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS ${table}_fts_insert AFTER INSERT ON ${table} BEGIN
      ${insert}
    END;
    CREATE TRIGGER IF NOT EXISTS ${table}_fts_delete AFTER DELETE ON ${table} BEGIN
      DELETE FROM ${index} WHERE rowid = old.rowid;
    END;
    CREATE TRIGGER IF NOT EXISTS ${table}_fts_update AFTER UPDATE ON ${table}
    WHEN old.rowid <> new.rowid OR old.deleted_at IS NOT new.deleted_at
      OR ${searchColumns.map(column => `old.${column} IS NOT new.${column}`).join(' OR ')}
    BEGIN
      DELETE FROM ${index} WHERE rowid = old.rowid;
      ${insert}
    END;
  `;
}

/** Mount alongside the host's schema in one transaction, including when nested in a host migration. */
export function migrateMemory(db: Pick<SqliteSyncClient, 'exec' | 'transaction'>): void {
  db.transaction(() => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS notes (${COMMON_COLUMNS}, ${NOTE_COLUMNS});
    CREATE TABLE IF NOT EXISTS procedures (${COMMON_COLUMNS}, ${PROCEDURE_COLUMNS});
    ${indexSchema(TABLES.note)}
    ${indexSchema(TABLES.procedure)}
    `);
  }).immediate();
}
