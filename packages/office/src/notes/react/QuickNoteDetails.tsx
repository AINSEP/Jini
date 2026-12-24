import { useCallback, useEffect, useRef, useState } from 'react';
import type { Note, NoteLink, NotesOperations } from '../wire.js';
import { Backlinks } from './Backlinks.js';
import { mergeNoteList, mergeNoteTags } from './merge-note-list.js';
import { NoteLinks } from './NoteLinks.js';
import type { NotesUi } from './ports.js';

export function QuickNoteDetails({ id, notes, ui }: { id: string; notes?: NotesOperations; ui: NotesUi }) {
  const { useT, IconButton, PageDialog } = ui;
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!notes) return null;
  return <>
    <IconButton label={t('Note links and tags')} icon="links-line" onClick={() => setOpen(true)} />
    {open && <PageDialog title={t('Note links and tags')} close={() => setOpen(false)}>
      <NoteDetails ui={ui} notes={notes} id={id} />
    </PageDialog>}
  </>;
}

/** The note as last read. A later read can fail, for one because the note was deleted, and the form built from it must stay. */
function useLastNote(id: string, value: Note | undefined) {
  const [seen, setSeen] = useState<Note>();
  useEffect(() => { if (value) setSeen(value); }, [value]);
  return value ?? (seen?.id === id ? seen : undefined);
}

function NoteDetails({ notes, id, ui, useLastNoteHook = useLastNote }: {
  notes: NotesOperations; id: string; ui: NotesUi; useLastNoteHook?: typeof useLastNote;
}) {
  const { useT, useNotesRead } = ui;
  const t = useT();
  const read = useCallback(() => notes.get({ id }), [notes, id]);
  const result = useNotesRead({ bridge: notes, read });
  const note = useLastNoteHook(id, result?.value);
  const failed = result?.error;
  if (!note) return failed ? <p role="alert">{failed}</p> : <p role="status">{t('Opening note details…')}</p>;
  // Keyed by note, not revision: the note saving itself must not rebuild a form that is being typed in.
  return <>
    {failed && <p role="alert">{failed}</p>}
    <NoteMetadata ui={ui} key={note.id} notes={notes} note={note} />
  </>;
}

/**
 * What the person typed in one field, and the note's list they started from. It stands until a save has
 * stored it and the note shown here has reached that revision; the field then follows the note again,
 * without showing the older value first.
 */
function useFieldEdit<T, E>(revision: number, current: E[]) {
  const [edit, setEdit] = useState<{ value: T; base: E[]; savedIn?: number }>();
  const standing = (candidate: typeof edit) => candidate && revision < (candidate.savedIn ?? Infinity) ? candidate : undefined;
  const typed = standing(edit);
  return {
    value: typed?.value,
    base: typed?.base ?? current,
    type: (value: T) => setEdit((previous) => ({ value, base: standing(previous)?.base ?? current })),
    // After a save the person has started from what they sent, so removing it later removes it. Only the
    // edit that the save sent is marked stored: one typed while it ran is a newer object and stays.
    saved: (savedIn: number, sent: E[]) => setEdit((latest) => latest && { ...latest, base: sent, ...(latest === typed ? { savedIn } : {}) }),
  };
}

function NoteMetadata({ notes, note, ui, useFieldEditHook = useFieldEdit }: { notes: NotesOperations; note: Note; ui: NotesUi; useFieldEditHook?: typeof useFieldEdit }) {
  const { useT, notesError } = ui;
  const t = useT();
  // A field the person has not changed keeps following the note.
  const tagsEdit = useFieldEditHook<string, string>(note.revision, note.tags);
  const linksEdit = useFieldEditHook<NoteLink[], NoteLink>(note.revision, note.links);
  const tags = tagsEdit.value ?? note.tags.join(', ');
  const links = linksEdit.value ?? note.links;
  const [message, report] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const { updatedAt: _updated, ...draft } = note;
      const typedTags = tags.split(',').map((tag) => tag.trim()).filter(Boolean);
      // The note may have gained or lost tags and links since the person started typing.
      const stored = await ui.mutateNote({
        ...draft, operation: 'update',
        links: mergeNoteList({ base: linksEdit.base, typed: links, latest: note.links }, (link) => `${link.kind}:${link.id}`),
        tags: mergeNoteTags({ base: tagsEdit.base, typed: typedTags, latest: note.tags }),
      });
      if (stored) { tagsEdit.saved(stored.revision, typedTags); linksEdit.saved(stored.revision, links); }
      report(t('Note details saved.'));
    } catch (error) { report(notesError({ error })); }
    saving.current = false;
    setBusy(false);
  };
  return <form className="jini-office-office-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <label>{t('Tags')} <input value={tags} onChange={(event) => tagsEdit.type(event.target.value)} /></label>
    <NoteLinks ui={ui} bridge={notes} links={links} exclude={note.id} onChange={({ links }) => linksEdit.type(links)} />
    <Backlinks ui={ui} bridge={notes} link={{ kind: 'note', id: note.id }} />
    <button type="submit" className="jini-office-button" disabled={busy}>{t('Save details')}</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
