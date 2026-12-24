import { randomUUID } from 'node:crypto';
import { allocateRecordSlug, type DeckDraft, type DeckSummary, type DeckTarget } from '../slides.js';
import { createDeckStore, type DeckPersistence, type DeckStore, type DeckTrashPort } from './store.js';
import { sanitizeSlide, sanitizeStyle } from './static-html.js';
import { ensureSchema, hasSlideColumn, type SlidesSqlitePort } from './sqlite-schema.js';

function deckStatements(db: SlidesSqlitePort) {
  const slugged = hasSlideColumn(db, 'office_slide_decks', 'slug');
  // Plain `?` only: node:sqlite in the app's runtime (Node 24.2, Electron 43) rejects a reused `?1` with
  // "column index out of range", so every slugged deck read failed while newer CI Node passed.
  const select = db.prepare(slugged ? `SELECT id, revision, draft, history, slug FROM office_slide_decks
    WHERE workspace_id = ? AND (id = ? OR slug = ? OR id = (
      SELECT deck_id FROM office_slide_deck_aliases WHERE workspace_id = ? AND slug = ?
    )) ORDER BY id = ? DESC LIMIT 1` : 'SELECT id, revision, draft, history FROM office_slide_decks WHERE workspace_id = ? AND id = ?');
  const list = db.prepare(`SELECT id, revision, ${slugged ? 'slug,' : ''} json_extract(draft, '$.title') AS title,
    json_extract(draft, '$.theme') AS theme, json_array_length(draft, '$.slides') AS slideCount
    FROM office_slide_decks WHERE workspace_id = ? ORDER BY rowid DESC`);
  const insert = db.prepare(slugged
    ? 'INSERT INTO office_slide_decks (workspace_id, id, revision, draft, history, slug) VALUES (?, ?, 1, ?, ?, ?)'
    : 'INSERT INTO office_slide_decks (workspace_id, id, revision, draft, history) VALUES (?, ?, 1, ?, ?)');
  const update = db.prepare(slugged
    ? 'UPDATE office_slide_decks SET draft = ?, history = ?, slug = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ? AND revision = ?'
    : 'UPDATE office_slide_decks SET draft = ?, history = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ? AND revision = ?');
  const slugOwner = slugged ? db.prepare(`SELECT id FROM office_slide_decks WHERE workspace_id = ? AND slug = ?
    UNION ALL SELECT deck_id FROM office_slide_deck_aliases WHERE workspace_id = ? AND slug = ?`) : undefined;
  const remove = db.prepare('DELETE FROM office_slide_decks WHERE workspace_id = ? AND id = ? AND revision = ?');
  return { slugged, select, list, insert, update, slugOwner, remove };
}

function bindDeckPersistence(db: SlidesSqlitePort, workspaceId: string): DeckPersistence {
  const { slugged, select, list, insert, update, slugOwner, remove } = deckStatements(db);
  const slugFor = (id: string, title: string) => allocateRecordSlug(title, 'deck',
    (candidate) => Boolean(slugOwner?.all(workspaceId, candidate, workspaceId, candidate).some((row) => (row as { id: string }).id !== id)));
  const read = ({ id }: { id: string }) => {
    // Legacy decks without a slug column are addressed only by ID.
    const row = select.get(workspaceId, ...(slugged ? [id, id, workspaceId, id, id] : [id])) as
      (DeckTarget & { draft: string; history: string; slug?: string | null }) | undefined;
    return row && { id: row.id, draft: JSON.parse(row.draft) as DeckDraft, history: JSON.parse(row.history) as DeckDraft[],
      revision: row.revision, ...(row.slug && { slug: row.slug }) };
  };
  function slugBindings(id: string, title: string): string[] {
    // Preserve the legacy schema without writing a slug on that path.
    if (!slugged) return [];
    const before = read({ id });
    return [before?.slug && before.draft.title === title ? before.slug : slugFor(id, title)];
  }
  return {
    read,
    insert: (id, draft) => { insert.run(workspaceId, id, JSON.stringify(draft), '[]', ...slugBindings(id, draft.title)); },
    update: ({ id, revision }, draft, history) =>
      Boolean(update.run(JSON.stringify(draft), JSON.stringify(history), ...slugBindings(id, draft.title), workspaceId, id, revision).changes),
    list: () => (list.all(workspaceId) as DeckSummary[]).map(({ slug, ...row }) => ({ ...row, ...(slug && { slug }) })),
    delete: ({ id, revision }) => Boolean(remove.run(workspaceId, id, revision).changes),
  };
}

/** Compatibility factory for an existing SQLite connection, including Node's DatabaseSync. */
export function sqliteDeckPersistence(db: SlidesSqlitePort, workspaceId = 'default'): DeckPersistence {
  ensureSchema(db);
  return bindDeckPersistence(db, workspaceId);
}

type OpenSlides = { port: SlidesSqlitePort; workspaceId: string } | { db: SlidesSqlitePort; workspaceId?: string };

export function openSlideDecks(options: OpenSlides & { changed: () => void; maxSlides?: number | undefined; trash?: DeckTrashPort }): DeckStore {
  // Only the legacy connection factory may omit workspace and initialize the schema on open.
  const { workspaceId, storage } = 'port' in options
    ? { workspaceId: options.workspaceId, storage: bindDeckPersistence(options.port, options.workspaceId) }
    : { workspaceId: options.workspaceId ?? 'default', storage: sqliteDeckPersistence(options.db, options.workspaceId) };
  return createDeckStore({ storage, workspaceId, changed: options.changed, maxSlides: options.maxSlides, trash: options.trash,
    newId: randomUUID, sanitizer: { sanitizeSlide, sanitizeStyle } });
}

export { ensureSchema, slidesMigrations, type SlidesSqlitePort } from './sqlite-schema.js';
export { openSlideMarkups } from './markups.js';
