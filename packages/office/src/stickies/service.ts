import type { z } from 'zod';
import { OfficeError } from '../core/errors.js';
import { type StickyBounds, type StickyMetadata, type StickyNote, type stickyPatch } from './wire.js';
import type { Notes } from '../notes/notes.js';

type Actor = { actor: 'agent' | 'user' | 'system'; turn?: string; operationId?: string };
type CreateTask = (input: {
  actor: 'agent' | 'user';
  input: { title: string; fields: { notes: string } };
  record: (input: { task: { id: string } }) => void;
}) => { id: string };
/** Host limits applied when a sticky becomes a to-do: to-do notes length and links on the note. None by default. */
type TaskLimits = { text?: number | undefined; links?: number | undefined };
export type StickyQuery = { id?: string; query?: string; offset?: number };
export type StickyMutation =
  | ({ operation: 'create'; text: string; color: StickyMetadata['color'] })
  | ({ operation: 'update' } & z.infer<typeof stickyPatch>)
  | ({ operation: 'move'; id: string; position: number })
  | ({ operation: 'pin'; id: string; bounds?: StickyBounds | undefined })
  | ({ operation: 'unpin'; id: string });

export interface StickyWindows {
  show(note: StickyNote): void;
  hide(id: string): void;
}

export type StickyStorage = {
  get(id: string): StickyNote | undefined;
  list(query?: string): StickyNote[];
  pinned(): StickyNote[];
  save(id: string, data: StickyMetadata | null): void;
};

const firstLine = (text: string) => text.split(/\r?\n/u).find((line) => line.trim())?.trim() ?? '';

type Get = (id: string) => NonNullable<ReturnType<StickyStorage['get']>>;

function bindEdits({ storage, get, patch, write, notes }: {
  storage: StickyStorage; get: Get; patch: (id: string, next: Partial<StickyMetadata>) => void;
  write: (work: () => void) => void; notes: Notes;
}) {
  const create = ({ text, color }: { text: string; color: StickyMetadata['color'] }) => {
    let id!: string;
    write(() => {
      const order = (storage.list().at(-1)?.order ?? -1) + 1;
      id = notes.create({ title: firstLine(text).slice(0, 160) || 'Untitled sticky', body: text, tags: [], links: [] }).id;
      storage.save(id, { color, order, pinned: false });
    });
    return get(id);
  };
  const update = ({ id, text, revision, color }: z.infer<typeof stickyPatch>) => {
    write(() => {
      get(id);
      if (text !== undefined && revision !== undefined) {
        const { tags, links } = notes.get({ id });
        notes.update({ id, revision, title: firstLine(text).slice(0, 160) || 'Untitled sticky', body: text, tags, links });
      }
      if (color !== undefined) patch(id, { color });
    });
    return get(id);
  };
  const move = ({ id, position }: { id: string; position: number }) => {
    write(() => reorder(storage, id, position));
    return get(id);
  };
  return { create, update, move };
}

function reorder(storage: StickyStorage, id: string, position: number) {
  const items = storage.list();
  const index = items.findIndex(note => note.id === id);
  // Positions are one-based across the whole saved board.
  if (index < 0 || position < 1 || position > items.length || !Number.isInteger(position)) {
    throw new OfficeError('invalid-range', 'Choose a position on the Stickies board.');
  }
  const item = items.splice(index, 1)[0]!;
  items.splice(position - 1, 0, item);
  items.forEach(({ id, color, pinned, order, bounds }, next) => {
    // Only rows whose position moved need a metadata update.
    if (next !== order) storage.save(id, { color, pinned, bounds, order: next });
  });
}

function bindConversion({ get, notes, createTask, taskLimits = {}, storage, changed, windows }: {
  get: Get; notes: Notes; createTask?: CreateTask | undefined; storage: StickyStorage; changed: () => void; windows?: StickyWindows | undefined;
  taskLimits?: TaskLimits | undefined;
}) {
  return ({ id, revision }: { id: string; revision?: number }, { actor }: Pick<Actor, 'actor'> & { actor: 'agent' | 'user' }) => {
    if (!createTask) throw new OfficeError('missing-capability', 'The host has not connected tasks.');
    const sticky = get(id);
    // Direct hosts can bind task conversion to the revision they reviewed.
    if (revision !== undefined && revision !== sticky.revision) throw new OfficeError('stale-revision', 'The sticky changed before conversion.');
    const title = firstLine(sticky.text);
    if (!title) throw new OfficeError('invalid-data', 'Write something before converting this sticky.');
    const task = createTask({
      actor, input: { title: title.slice(0, 120), fields: { notes: sticky.text.slice(0, taskLimits.text) } },
      record: ({ task }) => {
        const { body, tags, links, revision, title } = notes.get({ id });
        // The host calls record inside the task transaction, so a stale sticky also rolls back the task.
        if (revision !== sticky.revision) throw new OfficeError('stale-revision', 'The sticky changed before conversion.');
        // A note already at the link limit keeps the links it has, so the task link is left off.
        notes.update({ id, body, tags, title, revision, links: [...links, { kind: 'task' as const, id: task.id }].slice(0, taskLimits.links) });
        storage.save(id, null);
      },
    });
    changed();
    windows?.hide(id);
    return { id: task.id, noteId: id };
  };
}

export function createStickies({ storage, transaction, notes, createTask, taskLimits, moveToTrash, changed, windows, desktopAvailable = !!windows }: {
  storage: StickyStorage; transaction: (input: { work: () => void }) => void; notes: Notes; createTask?: CreateTask;
  taskLimits?: TaskLimits | undefined;
  moveToTrash: (id: string, caller: Actor) => void; changed: () => void; desktopAvailable?: boolean; windows?: StickyWindows;
}) {
  const get = (id: string) => {
    const note = storage.get(id);
    if (!note) throw new OfficeError('not-found', 'This sticky is unavailable.');
    return note;
  };
  const write = (work: () => void) => { transaction({ work }); changed(); };
  const patch = (id: string, next: Partial<StickyMetadata>) => {
    const { color, order, pinned, bounds } = get(id);
    storage.save(id, { color, order, pinned, bounds, ...next });
  };
  const pin = ({ id, pinned, bounds }: { id: string; pinned: boolean; bounds?: StickyBounds | undefined }) => {
    // Native windows are optional for browser hosts.
    if (pinned && !desktopAvailable) throw new OfficeError('missing-capability', 'The host has not connected sticky windows.');
    write(() => patch(id, { pinned, ...(bounds && { bounds }) }));
    const item = get(id);
    // Native windows follow the committed board state.
    if (pinned) windows?.show(item);
    else windows?.hide(id);
    return item;
  };
  const toTask = bindConversion({ get, notes, createTask, taskLimits, storage, changed, windows });
  const edits = bindEdits({ storage, get, patch, write, notes });
  return {
    get, ...edits, pin,
    listStickies({ id, query, offset = 0 }: StickyQuery = {}) {
      const items = id === undefined ? storage.list(query) : [get(id)];
      return { items: items.slice(offset), total: items.length, desktopAvailable };
    },
    mutateSticky(input: StickyMutation) {
      switch (input.operation) {
        case 'create': return edits.create(input);
        case 'update': return edits.update(input);
        case 'move': return edits.move(input);
        case 'pin': return pin({ ...input, pinned: true });
        case 'unpin': return pin({ ...input, pinned: false });
      }
    },
    toTask, toTodo: toTask, desktopAvailable, list: storage.list, pinned: storage.pinned, find: storage.get,
    saveBounds: (id: string, bounds: StickyBounds) => { if (storage.get(id)) patch(id, { bounds }); },
    remove: (id: string, caller: Actor) => { get(id); moveToTrash(id, caller); windows?.hide(id); },
  };
}

export type Stickies = ReturnType<typeof createStickies>;
