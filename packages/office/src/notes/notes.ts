import { ftsTerms } from '../core/note-search.js';
import { OfficeError } from '../core/errors.js';
import { z } from 'zod';
import { noteLink, type NoteDraft, type NoteLink } from './wire.js';
import type { NoteStorage } from './storage.js';

/** Host limits on a note's fields and on how many notes a query returns. None by default. */
export type NoteLimits = {
  title?: number | undefined; body?: number | undefined; tags?: number | undefined; tagLength?: number | undefined;
  links?: number | undefined; results?: number | undefined;
};
type Ports = { storage: NoteStorage; now: () => number; newId: () => string; limits?: NoteLimits | undefined };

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

function within(what: string, actual: number, limit = Infinity) {
  if (actual > limit) throw new OfficeError('invalid-data', `A note can have at most ${limit} ${what}. This one has ${actual}.`);
}

function assertNoteLimits(draft: NoteDraft, limits: NoteLimits) {
  within('title characters', draft.title.length, limits.title);
  within('body characters', draft.body.length, limits.body);
  within('tags', draft.tags.length, limits.tags);
  within('characters in one tag', Math.max(0, ...draft.tags.map((tag) => tag.length)), limits.tagLength);
  within('links', draft.links.length, limits.links);
}

function normalize({ draft, id, limits }: { draft: NoteDraft; id: string; limits: NoteLimits }) {
  const tags = [...new Set(draft.tags.map((tag) => tag.toLowerCase()))];
  const links = [...new Map(draft.links.map((link) => [`${link.kind}:${link.id}`, link])).values()];
  if (links.some((link) => link.kind === 'note' && link.id === id)) throw new OfficeError('invalid-data', 'A note cannot link to itself.');
  const normalized = { ...draft, tags, links };
  assertNoteLimits(normalized, limits);
  return normalized;
}

export function createNotes({ storage, now, newId, limits = {} }: Ports) {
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
    return { notes: matches.slice(0, limits.results), truncated: matches.length > (limits.results ?? Infinity) };
  };
  const create = (input: NoteDraft) => {
    const id = newId();
    const draft = normalize({ draft: parse(draftFields, input), id, limits });
    const note = { ...draft, id, revision: 1, updatedAt: now() };
    storage.save({ note });
    return note;
  };
  const update = (input: NoteDraft & { id: string; revision: number }) => {
    const { id, revision, ...body } = parse(updateFields, input);
    const note = { ...normalize({ draft: body, id, limits }), id, revision: revision + 1, updatedAt: now() };
    storage.save({ note, previous: revision });
    return note;
  };
  return {
    get, find: list, list, create, update,
    save: (input: NoteDraft | (NoteDraft & { id: string; revision: number })) =>
      'id' in input ? update(input) : create(input),
    links: ({ id }: { id: string }) => get({ id }).links,
    backlinks: (link: NoteLink) => storage.backlinks(link).slice(0, limits.results),
    append: ({ id, revision, markdown }: { id: string; revision: number; markdown: string }) => {
      const note = get({ id });
      if (note.revision !== revision) throw new OfficeError('stale-revision', 'This note changed. Read the current revision before appending.');
      const body = [note.body, markdown].filter(Boolean).join('\n\n');
      within('body characters', body.length, limits.body);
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
