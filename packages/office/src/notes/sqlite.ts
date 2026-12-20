import { OfficeError } from '../core/errors.js';
import type { SqliteClient } from '@jini-ai/core/contracts/storage';
import type { Note, NoteLink, NoteSummary } from './wire.js';
import type { NoteStorage } from './storage.js';

type SummaryRow = Omit<NoteSummary, 'tags'> & { tags: string };
type NoteRow = SummaryRow & Pick<Note, 'body'>;
const summary = 'n.id, n.title, n.tags, n.revision, n.updated_at AS updatedAt';
const conflict = 'This note changed or was removed. Reopen it to see the current version.';

function decode<Row extends SummaryRow>({ row }: { row: Row }) {
  return { ...row, tags: JSON.parse(row.tags) as string[] };
}

type Visibility = (idColumn: string) => string;
type Ports = { live?: Visibility; db: Pick<SqliteClient, 'prepare'>; transaction: (input: { work: () => void }) => void };

function bindWrites({ db, transaction, live = () => '1' }: Ports): Pick<NoteStorage, 'save' | 'remove'> {
  const insert = db.prepare('INSERT INTO notes(id, title, body, tags, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  const update = db.prepare(`UPDATE notes SET title=?, body=?, tags=?, revision=?, updated_at=? WHERE id=? AND revision=? AND ${live('notes.id')}`);
  const remove = db.prepare('DELETE FROM notes WHERE id=? AND revision=?');
  const clearLinks = db.prepare(`DELETE FROM notes_links WHERE note_id=? AND (kind <> 'note' OR ${live('notes_links.target_id')})`);
  const clearIncoming = db.prepare("DELETE FROM notes_links WHERE kind='note' AND target_id=?");
  const addLink = db.prepare('INSERT INTO notes_links(note_id, kind, target_id) VALUES (?, ?, ?)');
  const get = db.prepare(`SELECT id FROM notes WHERE id = ? AND ${live('notes.id')}`);
  return {
    save: ({ note, previous }) => transaction({ work: () => {
      const { id, title, body, tags, revision, updatedAt, links } = note;
      const values = [title, body, JSON.stringify(tags), revision, updatedAt];
      if (previous === undefined) insert.run(id, ...values);
      else if (!update.run(...values, id, previous).changes) throw new OfficeError('stale-revision', conflict);
      clearLinks.run(id);
      for (const link of links) {
        if (link.kind === 'note' && !get.all(link.id).length) throw new OfficeError('not-found', 'A linked note is unavailable.');
        addLink.run(id, link.kind, link.id);
      }
    } }),
    remove: ({ id, revision }) => transaction({ work: () => {
      if (!remove.run(id, revision).changes) throw new OfficeError('stale-revision', conflict);
      clearIncoming.run(id);
    } }),
  };
}

export function createSqliteNotesStorage({ db, transaction, live = () => '1' }: Ports): NoteStorage {
  const detail = db.prepare(`SELECT ${summary}, n.body FROM notes n WHERE n.id=? AND ${live('n.id')}`);
  const links = db.prepare(`SELECT kind, target_id AS id FROM notes_links WHERE note_id=?
    AND (kind <> 'note' OR ${live('notes_links.target_id')}) ORDER BY rowid`);
  const recent = db.prepare(`SELECT ${summary} FROM notes n WHERE ${live('n.id')} ORDER BY n.updated_at DESC, n.rowid DESC`);
  const search = db.prepare(`SELECT ${summary} FROM notes_fts JOIN notes n ON notes_fts.rowid=n.rowid
    WHERE notes_fts MATCH ? AND ${live('n.id')} ORDER BY bm25(notes_fts, 5, 1, 3), n.updated_at DESC`);
  const backlinks = db.prepare(`SELECT ${summary} FROM notes_links l JOIN notes n ON n.id=l.note_id
    WHERE l.kind=? AND l.target_id=? AND ${live('n.id')} ORDER BY n.updated_at DESC`);
  return {
    get: ({ id }) => {
      const [row] = detail.all(id) as NoteRow[];
      if (row) return { ...decode({ row }), links: links.all(id) as NoteLink[] };
    },
    find: ({ terms }) => ((terms ? search.all(terms) : recent.all()) as SummaryRow[]).map((row) => decode({ row })),
    backlinks: ({ kind, id }) => (backlinks.all(kind, id) as SummaryRow[]).map((row) => decode({ row })),
    ...bindWrites({ db, transaction, live }),
  };
}

export { notesSchemaV1, migrateStickies } from './schema.js';
