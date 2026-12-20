import { ftsTerms } from '../core/note-search.js';
import { OfficeError } from '../core/errors.js';
import { z } from 'zod';
import { noteLink, type NoteDraft } from './wire.js';
import type { NoteStorage } from './storage.js';

type Ports = { storage: NoteStorage; now: () => number; newId: () => string };

const draftFields = z.strictObject({
  title: z.string().trim().min(1),
  body: z.string(),
  tags: z.array(z.string().trim().min(1)),
  links: z.array(noteLink.extend({ id: z.string().min(1) })),
});
const updateFields = draftFields.extend({ id: z.string(), revision: z.number().int().positive() });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new OfficeError('invalid-data', `Invalid note ${issue?.path.join('.') || 'input'}. ${issue?.message ?? ''}`);
  }
  return result.data;
}

function normalize({ draft, id }: { draft: NoteDraft; id: string }) {
  const tags = [...new Set(draft.tags.map((tag) => tag.toLowerCase()))];
  const links = [...new Map(draft.links.map((link) => [`${link.kind}:${link.id}`, link])).values()];
  if (links.some((link) => link.kind === 'note' && link.id === id)) throw new OfficeError('invalid-data', 'A note cannot link to itself.');
  return { ...draft, tags, links };
}

export function createNotes({ storage, now, newId }: Ports) {
  const get = (target: string | { id: string }) => {
    const id = typeof target === 'string' ? target : target.id;
    const note = storage.get({ id });
    if (!note) throw new OfficeError('not-found', 'This note is unavailable.');
    return note;
  };
  const list = ({ query }: { query: string }) => {
    const terms = ftsTerms({ query });
    // A punctuation-only query is distinct from listing recent notes.
    const matches = query.trim() && !terms ? [] : storage.find({ terms });
    return { notes: matches, truncated: false };
  };
  const create = (input: NoteDraft) => {
    const id = newId();
    const draft = normalize({ draft: parse(draftFields, input), id });
    const note = { ...draft, id, revision: 1, updatedAt: now() };
    storage.save({ note });
    return note;
  };
  const update = (input: NoteDraft & { id: string; revision: number }) => {
    const { id, revision, ...body } = parse(updateFields, input);
    const note = { ...normalize({ draft: body, id }), id, revision: revision + 1, updatedAt: now() };
    storage.save({ note, previous: revision });
    return note;
  };
  return {
    get, find: list, list, create, update,
    save: (input: NoteDraft | (NoteDraft & { id: string; revision: number })) =>
      'id' in input ? update(input) : create(input),
    links: ({ id }: { id: string }) => get({ id }).links,
    backlinks: storage.backlinks,
    append: ({ id, revision, markdown }: { id: string; revision: number; markdown: string }) => {
      const note = get({ id });
      if (note.revision !== revision) throw new OfficeError('stale-revision', 'This note changed. Read the current revision before appending.');
      const body = [note.body, markdown].filter(Boolean).join('\n\n');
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
