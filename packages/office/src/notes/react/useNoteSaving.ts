import { useLayoutEffect, useRef, useState } from 'react';
import { limitSave } from '../../slides/react/live-decks.js';
import type { Note, NoteDraft, NoteLink, NotesMutation } from '../wire.js';
import type { NotesUi } from './ports.js';

export type NoteFields = { title: string; body: string; tags: string; links: NoteLink[] };
/** A draft whose editor has closed. `note` reads the version a save should now be based on. */
export type LeftDraft = { draft: NoteDraft; note(): Note | undefined };

export type NoteSavingInput = {
  ui: NotesUi; fields: NoteFields; note?: Note | undefined; unsaved?: boolean | undefined;
  discarded?: { current: boolean } | undefined;
  onSaved(input: Note, state: { dirty: boolean }): void; onRemoved(): void; onEdit?: (() => void) | undefined;
  onLeave?: ((saving: Promise<void>, left: LeftDraft) => void) | undefined;
};

type Status = string | Awaited<ReturnType<NotesUi['copySource']>>;

function toDraft({ title, body, tags, links }: NoteFields): NoteDraft {
  return { title, body, tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean), links };
}

function buildMutation({ draft, note, remove }: { draft: NoteDraft; note?: Note | undefined; remove: boolean }): NotesMutation {
  if (!note) return { ...draft, operation: 'create' };
  const { id, revision } = note;
  return remove ? { operation: 'remove', id, revision } : { ...draft, operation: 'update', id, revision };
}

const isBlank = ({ title, body, tags, links }: NoteFields) => !`${title}${body}${tags}`.trim() && !links.length;

type Latest = { current: NoteSavingInput };
type Ref<T> = { current: T };
type Memory = {
  /** The stored version the draft is based on, so a newer one is refused and never overwritten. */
  base: Ref<Note | undefined>;
  edits: Ref<number>; saved: Ref<number>;
  running: Ref<Promise<Note | null> | undefined>;
  gone: Ref<boolean>;
};

function useMemory({ note, unsaved }: NoteSavingInput): Memory {
  return { base: useRef(note), edits: useRef(unsaved ? 1 : 0), saved: useRef(0), running: useRef<Promise<Note | null> | undefined>(undefined), gone: useRef(false) };
}

const isDirty = (latest: Latest, { base, edits, saved }: Memory) =>
  edits.current !== saved.current && (Boolean(base.current) || !isBlank(latest.current.fields));

async function commit(latest: Latest, memory: Memory, remove: boolean) {
  const sent = memory.edits.current;
  const { ui, fields } = latest.current;
  const stored = await ui.mutateNote(buildMutation({ draft: toDraft(fields), note: memory.base.current, remove }));
  if (stored) memory.base.current = stored;
  memory.saved.current = stored ? sent : memory.edits.current;
  return stored;
}

function send(latest: Latest, memory: Memory, remove: boolean) {
  const saving = commit(latest, memory, remove);
  memory.running.current = saving;
  const done = () => { if (memory.running.current === saving) memory.running.current = undefined; };
  void saving.then(done, done);
  return saving;
}

type Show = { busy(value: boolean): void; status(value: Status): void };

/** A closed editor reports nothing: its callbacks would move the user back to the note they left. */
function report(latest: Latest, memory: Memory, show: Show, stored: Note | null) {
  if (memory.gone.current) return;
  const { onSaved, onRemoved } = latest.current;
  if (!stored) { onRemoved(); return; }
  onSaved(stored, { dirty: memory.edits.current !== memory.saved.current });
  show.status('Note saved.');
}

async function run(latest: Latest, memory: Memory, show: Show, remove: boolean) {
  if (!memory.gone.current) latest.current.onEdit?.();
  show.busy(true);
  show.status('');
  try { report(latest, memory, show, await send(latest, memory, remove)); }
  catch (error) { show.status(latest.current.ui.notesError({ error })); throw error; }
  finally { show.busy(false); }
}

/** Waits for a save already running instead of sending a second one, then saves what came after it. */
async function flush(latest: Latest, memory: Memory, show: Show) {
  while (memory.running.current) await memory.running.current;
  if (isDirty(latest, memory)) await run(latest, memory, show, false);
}

function saveOnLeave(latest: Latest, memory: Memory, show: Show) {
  const { discarded, ui, onLeave, fields } = latest.current;
  if (discarded?.current || !isDirty(latest, memory)) return;
  const saving = limitSave(flush(latest, memory, show));
  onLeave?.(saving, { draft: toDraft(fields), note: () => memory.base.current });
  ui.onLeaveSave?.(saving, { id: memory.base.current?.id ?? '', title: fields.title });
  // Without a host or a page to take it, the failure still has to be handled.
  void saving.catch(() => {});
}

/** Saves the draft on request, when its editor closes, and for a host that is closing its window. */
export function useNoteSaving(input: NoteSavingInput) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>('');
  const latest = useRef(input);
  latest.current = input;
  const memory = useMemory(input);
  const show: Show = { busy: setBusy, status: setStatus };
  // A layout effect, because it still runs while the page is being taken down.
  useLayoutEffect(() => {
    memory.gone.current = false;
    if (latest.current.discarded) latest.current.discarded.current = false;
    const unguard = latest.current.ui.guardClose?.({
      unsaved: () => isDirty(latest, memory),
      version: () => JSON.stringify(latest.current.fields),
      save: () => flush(latest, memory, show),
    });
    return () => { unguard?.(); memory.gone.current = true; saveOnLeave(latest, memory, show); };
  }, []);
  return {
    busy, status, setStatus,
    edit: () => { memory.edits.current++; latest.current.onEdit?.(); },
    // The failure is already shown in the editor.
    save: ({ remove = false }: { remove?: boolean }) => run(latest, memory, show, remove).catch(() => {}),
  };
}
