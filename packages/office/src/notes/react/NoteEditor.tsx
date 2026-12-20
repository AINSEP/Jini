import { useRef, useState } from 'react';
import type { Note, NoteDraft, NoteLink, NotesOperations, NotesMutation } from '../wire.js';
import { Backlinks } from './Backlinks.js';
import { NoteLinks } from './NoteLinks.js';
import type { NotesUi } from './ports.js';

export type EditorProps = { bridge: NotesOperations; ui: NotesUi; note?: Note | undefined; initial?: NoteDraft; onSaved(input: Note, state: { dirty: boolean }): void; onRemoved(): void; onEdit?(): void };

const empty: NoteDraft = { title: '', body: '', tags: [], links: [] };

function buildMutation({ draft, note, remove }: { draft: NoteDraft; note?: Note | undefined; remove: boolean }): NotesMutation {
  if (!note) return { ...draft, operation: 'create' };
  const { id, revision } = note;
  return remove ? { operation: 'remove', id, revision } : { ...draft, operation: 'update', id, revision };
}

function useNoteDraft({ note, initial, onSaved, onRemoved, onEdit, ui }: EditorProps) {
  const seed = note ?? initial ?? empty;
  const [title, setTitle] = useState(seed.title);
  const [body, setBody] = useState(seed.body);
  const [tags, setTags] = useState(seed.tags.join(', '));
  const [links, setLinks] = useState<NoteLink[]>(seed.links);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | Awaited<ReturnType<NotesUi['copySource']>>>('');
  const draftVersion = useRef(0);
  const edit = () => { draftVersion.current++; onEdit?.(); };
  const save = async ({ remove = false }: { remove?: boolean }) => {
    const submittedVersion = draftVersion.current;
    onEdit?.();
    setBusy(true);
    setStatus('');
    const draft = { title, body, tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean), links };
    try {
      const saved = await ui.mutateNote(buildMutation({ draft, note, remove }));
      if (saved) { onSaved(saved, { dirty: draftVersion.current !== submittedVersion }); setStatus('Note saved.'); }
      else onRemoved();
    } catch (error) { setStatus(ui.notesError({ error })); }
    finally { setBusy(false); }
  };
  return { title, setTitle, body, setBody, tags, setTags, links, setLinks, busy, status, setStatus, edit, save };
}

function NoteActions({ view, note, ui }: { view: ReturnType<typeof useNoteDraft>; note?: Note | undefined; ui: NotesUi }) {
  const { useT, Glyph, IconButton, WorkspaceConfirmation, copySource } = ui;
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  return <div className="jini-office-page-actions">
    <button type="submit" className="jini-office-button is-primary" disabled={view.busy || !view.title.trim()}><Glyph name="save-line" />{t('Save note')}</button>
    {note && <IconButton label={t('Copy chat reference')} icon="file-copy-line" onClick={() => {
      void copySource({ source: { kind: 'note', id: note.id } }).then(view.setStatus);
    }} />}
    {note && <button className="jini-office-button" type="button" disabled={view.busy} onClick={() => setConfirm(true)}>
      <Glyph name="delete-bin-line" />{t('Move to Trash')}</button>}
    {note && confirm && <WorkspaceConfirmation title={t('Move note to Trash?')} confirmLabel={t('Confirm move to Trash')}
      cancelLabel={t('Keep note')} tone="danger" pending={view.busy}
      body={<p>{t('Move “{title}” to Trash?', { title: note.title })}</p>}
      onCancel={() => setConfirm(false)} onConfirm={async () => { await view.save({ remove: true }); setConfirm(false); }} />}
  </div>;
}

function noteContext(pageEntity: NotesUi['pageEntity'], note?: Note) {
  return note && pageEntity({ kind: 'note', id: note.id, title: note.title, revision: note.revision }, true);
}

export function NoteEditor({ useDraft = useNoteDraft, ...props }: EditorProps & { useDraft?: typeof useNoteDraft }) {
  const { bridge, note, initial, ui } = props;
  const { useT, useImageSource, Glyph, pageEntity, RichTextEditor } = ui;
  const t = useT();
  const view = useDraft(props);
  const imageSource = useImageSource({ bridge });
  return <form className="jini-office-card jini-office-note-editor" {...noteContext(pageEntity, note)} onSubmit={(event) => { event.preventDefault(); void view.save({}); }}>
    <div className="jini-office-note-fields">
      <label>{t('Title')}<input value={view.title} maxLength={160} onChange={(event) => { view.edit(); view.setTitle(event.target.value); }} /></label>
      <label>{t('Tags')}<input placeholder={t('Separate tags with commas')} value={view.tags} onChange={(event) => { view.edit(); view.setTags(event.target.value); }} /></label>
    </div>
    <RichTextEditor translate={t} icon={Glyph} label={t('Document content')} initialMarkdown={note?.body ?? initial?.body ?? ''} onChange={({ markdown }) => { view.edit(); view.setBody(markdown); }} imageSource={imageSource} />
    <NoteLinks ui={ui} bridge={bridge} links={view.links} exclude={note?.id} onChange={({ links }) => { view.edit(); view.setLinks(links); }} />
    <NoteActions ui={ui} note={note} view={view} />
    <NoteStatus status={view.status} ui={ui} />
    {note && <Backlinks ui={ui} bridge={bridge} link={{ kind: 'note', id: note.id }} />}
  </form>;
}

function NoteStatus({ status, ui }: { status: ReturnType<typeof useNoteDraft>['status']; ui: NotesUi }) {
  const t = ui.useT();
  if (!status) return null;
  return <p role="status">{typeof status === 'string' ? t(status)
    : t(status.copied ? 'Reference copied. Paste it into your chat message.' : 'Paste this reference into chat: {reference}',
      { reference: status.reference })}</p>;
}
