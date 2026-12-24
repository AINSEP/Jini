import { randomUUID } from 'node:crypto';
import type { SqliteDb, SqliteSyncStatement } from '@jini-ai/core/contracts/storage';

/** The subset of the shared synchronous SQLite contract used by Slides. */
export type SlidesSqlitePort = Pick<SqliteDb, 'exec'> & {
  prepare(sql: string): Pick<SqliteSyncStatement<(string | number)[]>, 'all' | 'get' | 'run'>;
};

const workspaceTables = ['office_slide_decks', 'office_slide_deck_aliases'] as const;
const markupTable = 'office_slide_review_markups';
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
// The markup key includes workspace so independent workspace IDs cannot reserve each other's annotations.
const scopeMarkups = `ALTER TABLE office_slide_review_markups RENAME TO office_slide_review_markups_legacy;
  CREATE TABLE office_slide_review_markups (
    workspace_id TEXT NOT NULL DEFAULT 'default', deck_id TEXT NOT NULL, slide_id TEXT NOT NULL,
    revision INTEGER NOT NULL, data TEXT NOT NULL, note TEXT NOT NULL,
    PRIMARY KEY(workspace_id, deck_id, slide_id)
  ) STRICT;
  INSERT INTO office_slide_review_markups (deck_id, slide_id, revision, data, note)
    SELECT deck_id, slide_id, revision, data, note FROM office_slide_review_markups_legacy;
  DROP TABLE office_slide_review_markups_legacy;`;
const workspaceIndexes = `CREATE INDEX IF NOT EXISTS office_slide_decks_workspace ON office_slide_decks(workspace_id, id);
  CREATE INDEX IF NOT EXISTS office_slide_aliases_workspace ON office_slide_deck_aliases(workspace_id, deck_id);
  CREATE TRIGGER IF NOT EXISTS office_slide_deck_delete AFTER DELETE ON office_slide_decks BEGIN
    DELETE FROM office_slide_deck_aliases WHERE workspace_id = OLD.workspace_id AND deck_id = OLD.id;
    DELETE FROM office_slide_review_markups WHERE workspace_id = OLD.workspace_id AND deck_id = OLD.id;
  END;`;

const addSlug = 'ALTER TABLE office_slide_decks ADD COLUMN slug TEXT;';
const scopeAliases = `DROP TRIGGER IF EXISTS office_slide_deck_delete;
  ALTER TABLE office_slide_deck_aliases RENAME TO office_slide_deck_aliases_legacy;
  CREATE TABLE office_slide_deck_aliases (
    workspace_id TEXT NOT NULL DEFAULT 'default', slug TEXT NOT NULL, deck_id TEXT NOT NULL,
    PRIMARY KEY(workspace_id, slug)
  ) STRICT;
  INSERT INTO office_slide_deck_aliases (workspace_id, slug, deck_id)
    SELECT workspace_id, slug, deck_id FROM office_slide_deck_aliases_legacy;
  DROP TABLE office_slide_deck_aliases_legacy;`;
const rememberSlug = `CREATE TRIGGER IF NOT EXISTS office_slide_remember_slug AFTER UPDATE OF slug ON office_slide_decks
  WHEN OLD.slug IS NOT NULL AND NEW.slug IS NOT OLD.slug BEGIN
    INSERT INTO office_slide_deck_aliases (workspace_id, slug, deck_id) VALUES (OLD.workspace_id, OLD.slug, OLD.id)
      ON CONFLICT (workspace_id, slug) DO NOTHING;
  END;`;

function ensureSlug(db: SlidesSqlitePort) {
  if (!hasSlideColumn(db, 'office_slide_decks', 'slug')) db.exec(addSlug);
  const aliases = db.prepare('PRAGMA table_info(office_slide_deck_aliases)').all() as Array<{ name: string; pk: number | bigint }>;
  if (!aliases.some(column => column.name === 'workspace_id' && Number(column.pk) > 0)) db.exec(scopeAliases);
  db.exec(workspaceIndexes + rememberSlug);
}

export const slidesMigrations = [base, {
  id: 'office-slides-002-workspaces',
  sql: [...workspaceTables.map(addWorkspace), scopeMarkups, workspaceIndexes].join('\n'),
}, {
  id: 'office-slides-003-slugs',
  sql: [addSlug, scopeAliases, workspaceIndexes, rememberSlug].join('\n'),
  /** Run this in the migration transaction for databases with a pre-existing slug column. */
  apply: ensureSlug,
}] as const;

export function hasSlideColumn(db: SlidesSqlitePort, table: typeof workspaceTables[number] | typeof markupTable, name: string): boolean {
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
    // Both the host migration and this convenience runner install the workspace markup key.
    if (!hasSlideColumn(db, markupTable, 'workspace_id')) db.exec(scopeMarkups);
    ensureSlug(db);
    db.exec(`RELEASE ${savepoint}`);
  } catch (error) {
    db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
    throw error;
  }
}
