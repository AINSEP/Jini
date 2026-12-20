import { OfficeError } from '../core/errors.js';
import type { SqliteClient } from '@jini-ai/core/contracts/storage';
import { stickyMetadata, type StickyMetadata, type StickyNote } from './wire.js';
import { ftsTerms } from '../core/note-search.js';

type Row = { id: string; title: string; text: string; revision: number; sticky: string };

function decode({ sticky, ...row }: Row): StickyNote {
  return { ...row, ...stickyMetadata.parse(JSON.parse(sticky)) };
}

export function createSqliteStickies({ db, live }: { db: Pick<SqliteClient, 'prepare'>; live: (column: string) => string }) {
  const columns = 'n.id, n.title, n.body AS text, n.revision, n.sticky';
  const where = `n.sticky IS NOT NULL AND ${live('n.id')}`;
  const order = "ORDER BY json_extract(n.sticky, '$.order'), n.rowid";
  const get = db.prepare(`SELECT ${columns} FROM notes n WHERE n.id = ? AND ${where}`);
  const list = db.prepare(`SELECT ${columns} FROM notes n WHERE ${where} ${order}`);
  const pinned = db.prepare(`SELECT ${columns} FROM notes n WHERE ${where} AND json_extract(n.sticky, '$.pinned') = 1 ${order}`);
  const search = db.prepare(`SELECT ${columns} FROM notes_fts JOIN notes n ON notes_fts.rowid = n.rowid
    WHERE notes_fts MATCH ? AND ${where} ${order}`);
  const write = db.prepare(`UPDATE notes SET sticky = ? WHERE id = ? AND ${live('notes.id')}`);
  return {
    get: (id: string) => {
      const [row] = get.all(id) as Row[];
      return row && decode(row);
    },
    list: (query = '') => {
      const terms = ftsTerms({ query });
      const rows = terms ? search.all(terms) : query.trim() ? [] : list.all();
      return (rows as Row[]).map(decode);
    },
    pinned: () => (pinned.all() as Row[]).map(decode),
    save: (id: string, data: StickyMetadata | null) => {
      if (!write.run(data ? JSON.stringify(stickyMetadata.parse(data)) : null, id).changes) throw new OfficeError('not-found', 'This sticky is unavailable.');
    },
  };
}
