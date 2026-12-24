import { useCallback, useRef, useState } from 'react';
import type { Note, NotePage, NotesOperations } from '../wire.js';
import { leftSavesSettled } from './left-saves.js';
import { NoteEditor } from './NoteEditor.js';
import type { NotesUi } from './ports.js';
import type { LeftDraft } from './useNoteSaving.js';
import { UnsavedNotes, useUnsavedNotes, type UnsavedNote } from './UnsavedNotes.js';

function NoteLibrary({ bridge, ui }: { bridge: NotesOperations; ui: NotesUi }) {
  const { useT, useNotesRead } = ui;
  const t = useT();
  const [query, setQuery] = useState('');
  const read = useCallback(() => bridge.search({ query }), [bridge, query]);
  const result = useNotesRead({ bridge, read });
  return <>
    <label className="jini-office-note-search">{t('Search notes')}<input type="search" value={query} maxLength={240} onChange={(event) => setQuery(event.target.value)} /></label>
    {result?.error && <p role="alert">{t(result.error)}</p>}
    {result?.value ? <NoteResults ui={ui} page={result.value} searching={Boolean(query.trim())} /> : !result?.error && <p role="status">{t('Loading notes…')}</p>}
  </>;
}

function NoteResults({ page: { notes, truncated }, searching, ui }: { page: NotePage; searching: boolean; ui: NotesUi }) {
  const { useI18n, EmptyState, pageEntity, linkHref } = ui;
  const { locale, t } = useI18n();
  if (!notes.length) return <EmptyState title={t('No notes found')}
    {...!searching && { hint: t('Choose New note to write your first one.') }} />;
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  return <>
    {truncated && <p role="status">{t('Notes shown: {count}. Search with more specific words to find the others.', { count: notes.length })}</p>}
    <ul className="jini-office-card-list jini-office-note-list">{notes.map(({ id, title, tags, updatedAt, revision }) =>
    <li className="jini-office-card" key={id} {...pageEntity({ kind: 'note', id, title, revision })}><a href={linkHref({ kind: 'note', id })}>{title}</a>
      <time dateTime={new Date(updatedAt).toISOString()}>{format.format(updatedAt)}</time>
      {!!tags.length && <span>{tags.join(' · ')}</span>}
    </li>)}</ul>
  </>;
}

type NoteEdit = { note: Note; dirty: boolean; editorKey: number };

function selectNoteRevision({ edit, latest, error }: { edit?: NoteEdit | undefined; latest?: Note | undefined; error?: string | undefined }): {
  note?: Note | undefined; editorKey?: number; error?: string | undefined; conflict?: boolean;
} {
  if (edit?.dirty) return { ...edit, conflict: Boolean(error || (latest && latest.revision > edit.note.revision)) };
  if (error) return { error };
  if (edit && (!latest || latest.revision <= edit.note.revision)) return edit;
  return latest ? { note: latest, editorKey: latest.revision } : {};
}

type OnLeave = (saving: Promise<void>, left: LeftDraft) => void;

function OpenNote({ bridge, id, ui, onLeave }: { bridge: NotesOperations; id: string; ui: NotesUi; onLeave: OnLeave }) {
  const { useT, useNotesRead, navigate } = ui;
  const t = useT();
  const read = useCallback(async () => { await leftSavesSettled(bridge); return bridge.get({ id }); }, [bridge, id]);
  const result = useNotesRead({ bridge, read });
  const [edit, setEdit] = useState<NoteEdit>();
  const discarded = useRef(false);
  const { note, editorKey, error, conflict } = selectNoteRevision({ edit, latest: result?.value, error: result?.error });
  if (error) return <p role="alert">{t(error)}</p>;
  if (!note || editorKey === undefined) return <p role="status">{t('Loading note…')}</p>;
  return <>
    {conflict && <p role="status">{t('This note changed while you were editing. Your draft is still here.')}
      {' '}<button type="button" className="jini-office-button" onClick={() => { discarded.current = true; setEdit(undefined); }}>{t('Discard draft and reload')}</button>
    </p>}
    <NoteEditor ui={ui} key={editorKey} bridge={bridge} note={note} discarded={discarded} onLeave={onLeave}
      onEdit={() => setEdit({ note, dirty: true, editorKey })}
      onSaved={(saved, { dirty }) => setEdit({ note: saved, dirty, editorKey })}
      onRemoved={() => { navigate('#/notes'); }} />
  </>;
}

/** An editor reopened on a draft that failed to save. */
function RestoredNote({ bridge, ui, restored, onLeave, close }: {
  bridge: NotesOperations; ui: NotesUi; restored: UnsavedNote; onLeave: OnLeave; close: () => void;
}) {
  const stored = restored.note();
  return <NoteEditor ui={ui} key={restored.key} bridge={bridge} unsaved initial={restored.draft}
    note={stored && { ...stored, ...restored.draft }} onLeave={onLeave} onRemoved={close}
    onSaved={(note) => { close(); ui.navigate(ui.linkHref({ kind: 'note', id: note.id })); }} />;
}

export function NotesPage({ bridge, ui, useUnsavedNotesHook = useUnsavedNotes }: { bridge?: NotesOperations; ui: NotesUi; useUnsavedNotesHook?: typeof useUnsavedNotes }) {
  const { useT, useRecordId, EmptyState } = ui;
  const t = useT();
  const id = useRecordId({ route: 'notes' });
  const [create, setCreate] = useState(false);
  const unsaved = useUnsavedNotesHook({ bridge, route: id });
  if (!bridge) return <EmptyState title={t('The host has not connected Office notes.')} />;
  const close = () => { setCreate(false); unsaved.close(); };
  return <div className="jini-office-page jini-office-notes-page">
    <NotesHeading ui={ui} editing={Boolean(id || create || unsaved.restored)} close={close} create={() => setCreate(true)} />
    <UnsavedNotes ui={ui} unsaved={unsaved} />
    {unsaved.restored
      ? <RestoredNote ui={ui} bridge={bridge} restored={unsaved.restored} onLeave={unsaved.onLeave} close={unsaved.close} />
      : <NotesContent ui={ui} bridge={bridge} id={id} create={create} setCreate={setCreate} onLeave={unsaved.onLeave} />}
  </div>;
}

function NotesHeading({ ui, editing, close, create }: { ui: NotesUi; editing: boolean; close: () => void; create: () => void }) {
  const { useT, Glyph, PageHeading } = ui;
  const t = useT();
  return <PageHeading title={t('Notes')} actions={editing
    ? <a className="jini-office-icon-button" href="#/notes" onClick={close} aria-label={t('Back to notes')} title={t('Back to notes')}><Glyph name="arrow-left-line" /></a>
    : <button type="button" className="jini-office-button is-primary" onClick={create}><Glyph name="add-line" />{t('New note')}</button>} />;
}

function NotesContent({ bridge, ui, id, create, setCreate, onLeave }: {
  bridge: NotesOperations; ui: NotesUi; id: string | undefined; create: boolean; setCreate: (value: boolean) => void; onLeave: OnLeave;
}) {
  if (id) return <OpenNote ui={ui} key={id} id={id} bridge={bridge} onLeave={onLeave} />;
  if (!create) return <NoteLibrary ui={ui} bridge={bridge} />;
  return <NoteEditor ui={ui} bridge={bridge} onLeave={onLeave} onRemoved={() => setCreate(false)}
    onSaved={(note) => { setCreate(false); ui.navigate(ui.linkHref({ kind: 'note', id: note.id })); }} />;
}
