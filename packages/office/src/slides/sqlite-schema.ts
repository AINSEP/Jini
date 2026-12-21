import { randomUUID } from 'node:crypto';
import type { SqliteDb, SqliteSyncStatement } from '@jini-ai/core/contracts/storage';

/** The subset of the shared synchronous SQLite contract used by Slides. */
export type SlidesSqlitePort = Pick<SqliteDb, 'exec'> & {
  prepare(sql: string): Pick<SqliteSyncStatement<(string | number)[]>, 'all' | 'get' | 'run'>;
};

const workspaceTables = ['office_slide_decks', 'office_slide_deck_aliases', 'office_slide_review_markups'] as const;
const base = {
  id: 'office-slides-001-base',
  sql: `CREATE TABLE IF NOT EXISTS office_slide_decks (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, draft TEXT NOT NULL, history TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS office_slide_deck_aliases (
    slug TEXT PRIMARY KEY, deck_id TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS office_slide_review_markups (
    deck_id TEXT NOT NULL, slide_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, note TEXT NOT NULL,
    PRIMARY KEY(deck_id, slide_id)
  ) STRICT;`,
};
const addWorkspace = (table: typeof workspaceTables[number]) =>
  `ALTER TABLE ${table} ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default';`;
const workspaceIndexes = `CREATE INDEX IF NOT EXISTS office_slide_decks_workspace ON office_slide_decks(workspace_id, id);
  CREATE INDEX IF NOT EXISTS office_slide_aliases_workspace ON office_slide_deck_aliases(workspace_id, deck_id);
  CREATE INDEX IF NOT EXISTS office_slide_markups_workspace ON office_slide_review_markups(workspace_id, deck_id);
  CREATE TRIGGER IF NOT EXISTS office_slide_deck_delete AFTER DELETE ON office_slide_decks BEGIN
    DELETE FROM office_slide_deck_aliases WHERE workspace_id = OLD.workspace_id AND deck_id = OLD.id;
    DELETE FROM office_slide_review_markups WHERE workspace_id = OLD.workspace_id AND deck_id = OLD.id;
  END;`;

export const slidesMigrations = [base, {
  id: 'office-slides-002-workspaces',
  sql: [...workspaceTables.map(addWorkspace), workspaceIndexes].join('\n'),
}] as const;

export function hasSlideColumn(db: SlidesSqlitePort, table: typeof workspaceTables[number], name: string): boolean {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(row => (row as { name: string }).name === name);
}

/** Apply the same schema without a host migration ledger. */
export function ensureSchema(db: SlidesSqlitePort): void {
  const savepoint = `office_slides_${randomUUID().replaceAll('-', '')}`;
  db.exec(`SAVEPOINT ${savepoint}`);
  try {
    db.exec(base.sql);
    for (const table of workspaceTables) {
      // A host runner or earlier open may already have applied the workspace migration.
      if (!hasSlideColumn(db, table, 'workspace_id')) db.exec(addWorkspace(table));
    }
    db.exec(workspaceIndexes);
    db.exec(`RELEASE ${savepoint}`);
  } catch (error) {
    db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
    throw error;
  }
}
