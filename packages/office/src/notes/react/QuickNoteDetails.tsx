import { useCallback, useRef, useState } from 'react';
import type { Note, NoteLink, NotesOperations } from '../wire.js';
import { Backlinks } from './Backlinks.js';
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

function NoteDetails({ notes, id, ui }: { notes: NotesOperations; id: string; ui: NotesUi }) {
  const { useT, useNotesRead } = ui;
  const t = useT();
  const read = useCallback(() => notes.get({ id }), [notes, id]);
  const result = useNotesRead({ bridge: notes, read });
  if (result?.error) return <p role="alert">{result.error}</p>;
  if (!result?.value) return <p role="status">{t('Opening note details…')}</p>;
  // Keyed by note, not revision: the note saving itself must not rebuild a form that is being typed in.
  return <NoteMetadata ui={ui} key={result.value.id} notes={notes} note={result.value} />;
}

function NoteMetadata({ notes, note, ui }: { notes: NotesOperations; note: Note; ui: NotesUi }) {
  const { useT, notesError } = ui;
  const t = useT();
  // A field the person has not changed keeps following the note.
  const [typedTags, setTags] = useState<string>();
  const [typedLinks, setLinks] = useState<NoteLink[]>();
  const tags = typedTags ?? note.tags.join(', ');
  const links = typedLinks ?? note.links;
  const [message, report] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const { updatedAt: _updated, ...draft } = note;
      await ui.mutateNote({ ...draft, operation: 'update', links, tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean) });
      report('Note details saved.');
    } catch (error) { report(notesError({ error })); }
    saving.current = false;
    setBusy(false);
  };
  return <form className="jini-office-office-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <label>{t('Tags')} <input value={tags} onChange={(event) => setTags(event.target.value)} /></label>
    <NoteLinks ui={ui} bridge={notes} links={links} exclude={note.id} onChange={({ links }) => setLinks(links)} />
    <Backlinks ui={ui} bridge={notes} link={{ kind: 'note', id: note.id }} />
    <button type="submit" className="jini-office-button" disabled={busy}>{t('Save details')}</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
