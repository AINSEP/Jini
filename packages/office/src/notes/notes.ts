import { OfficeError } from '../storage.js';
import { noteBody, noteDraft, noteUpdate, type NoteDraft } from './wire.js';
import type { NoteStorage } from './storage.js';

type Ports = { storage: NoteStorage; now: () => number; newId: () => string };

function normalize({ draft, id }: { draft: NoteDraft; id: string }) {
  const tags = [...new Set(draft.tags.map((tag) => tag.toLowerCase()))];
  const links = [...new Map(draft.links.map((link) => [`${link.kind}:${link.id}`, link])).values()];
  if (links.some((link) => link.kind === 'note' && link.id === id)) throw new OfficeError('invalid-data', 'A note cannot link to itself.');
  return { ...draft, tags, links };
}

export function ftsTerms({ query }: { query: string }) {
  return (query.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).map((word) => `"${word}"*`).join(' AND ');
}

export function createNotes({ storage, now, newId }: Ports) {
  const get = ({ id }: { id: string }) => {
    const note = storage.get({ id });
    if (!note) throw new OfficeError('not-found', 'This note is unavailable.');
    return note;
  };
  return {
    get,
    find: ({ query }: { query: string }) => {
      const terms = ftsTerms({ query });
      const matches = query.trim() && !terms ? [] : storage.find({ terms });
      return { notes: matches, truncated: false };
    },
    list: ({ query }: { query: string }) => {
      const terms = ftsTerms({ query });
      return { notes: query.trim() && !terms ? [] : storage.find({ terms }), truncated: false };
    },
    links: ({ id }: { id: string }) => get({ id }).links,
    backlinks: storage.backlinks,
    create: (input: NoteDraft) => {
      const id = newId();
      const draft = normalize({ draft: noteDraft.parse(input), id });
      const note = { ...draft, id, revision: 1, updatedAt: now() };
      storage.save({ note });
      return note;
    },
    update: (input: NoteDraft & { id: string; revision: number }) => {
      const { id, revision, ...body } = noteUpdate.parse(input);
      const note = { ...normalize({ draft: body, id }), id, revision: revision + 1, updatedAt: now() };
      storage.save({ note, previous: revision });
      return note;
    },
    append: ({ id, revision, markdown }: { id: string; revision: number; markdown: string }) => {
      const note = get({ id });
      if (note.revision !== revision) throw new OfficeError('stale-revision', 'This note changed. Read the current revision before appending.');
      const body = noteBody.parse([note.body, markdown].filter(Boolean).join('\n\n'));
      const saved = { ...note, body, revision: revision + 1, updatedAt: now() };
      storage.save({ note: saved, previous: revision });
      return saved;
    },
    restore: ({ note, expected }: { note: ReturnType<typeof get>; expected: number }) => {
      storage.save({ note: { ...note, revision: expected + 1, updatedAt: now() }, previous: expected });
    },
    remove: storage.remove,
  };
}

export type Notes = ReturnType<typeof createNotes>;
