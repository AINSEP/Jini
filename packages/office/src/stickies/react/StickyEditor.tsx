import { type StickyNote } from '../wire.js';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { StickyEditorUi } from './ports.js';

type Edit = { text: string; revision: number };
type EditorProps = {
  ui: StickyEditorUi;
  note: StickyNote; save: (input: Edit) => Promise<StickyNote>;
  close?: () => Promise<unknown>; convert?: (() => Promise<unknown>) | undefined;
  /** Attaches the host's draft controls. Defaults to whether `convert` is given. */
  draftControls?: boolean | undefined;
};

function useStickyDraft({ note, save, ui }: EditorProps) {
  const [draft, setDraft] = useState<Edit>();
  const [saved, setSaved] = useState<StickyNote>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { describeFailure } = ui;
  const pending = useRef(false);
  const current = saved && saved.revision > note.revision ? saved : note;
  const changed = draft !== undefined && draft.text !== current.text;
  const stale = changed && draft.revision !== current.revision;

  const commit = async (after?: () => Promise<unknown>) => {
    if (pending.current || stale) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      if (changed) { setSaved(await save(draft)); setDraft(undefined); }
      await after?.();
    } catch (problem) { setError(describeFailure(problem)); }
    finally { pending.current = false; setBusy(false); }
  };
  // Text typed without the tick is saved on the way out. `commit` skips a discarded or stale draft.
  const leave = useRef(commit);
  leave.current = commit;
  useEffect(() => {
    const flush = () => { void leave.current(); };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, []);
  return { busy, changed, stale, error, commit, text: draft?.text ?? current.text,
    update: (text: string) => setDraft({ text, revision: draft?.revision ?? current.revision }),
    discard: () => { setDraft(undefined); setError(''); } };
}

type Draft = ReturnType<typeof useStickyDraft>;

function editorKeys(event: KeyboardEvent<HTMLTextAreaElement>, draft: Draft) {
  if (event.nativeEvent.isComposing) return;
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    void draft.commit();
  } else if (event.key === 'Escape' && draft.changed && !draft.busy) {
    event.stopPropagation();
    draft.discard();
  }
}

const canSave = ({ changed, busy, stale }: Draft) => changed && !busy && !stale;

function EditActions({ draft, convert, draftControls, note, ui }: {
  ui: StickyEditorUi; draft: Draft; convert: EditorProps['convert']; draftControls: boolean; note: StickyNote;
}) {
  const t = ui.useT();
  const { IconButton, draftControl } = ui;
  const { busy, stale, changed, error, text } = draft;
  const message = stale ? 'This sticky changed elsewhere. Discard your draft to load the latest text.' : error;
  return <div className="jini-office-sticky-edit-actions">
    <IconButton icon="check-line" label={t('Save sticky text')} disabled={!canSave(draft)} onClick={() => { void draft.commit(); }} />
    {changed && <IconButton icon="arrow-go-back-line" label={t('Discard unsaved changes')} disabled={busy} onClick={draft.discard}
      {...(draftControls ? draftControl?.('discard', note, t('Discard unsaved changes')) : {})} />}
    {convert && <IconButton icon="task-line" label={t('Convert sticky to To-do')} disabled={busy || stale || !text.trim()}
      onClick={() => { void draft.commit(convert); }} />}
    {message && <span role="alert">{t(message)}</span>}
  </div>;
}

export function StickyEditor({ note, save, close, convert, draftControls = !!convert, ui, useDraft = useStickyDraft }: EditorProps & { useDraft?: typeof useStickyDraft }) {
  const t = ui.useT();
  const { IconButton, draftControl } = ui;
  const draft = useDraft({ note, save, ui });
  return <div className="jini-office-sticky-editor">
    {close && <header className="jini-office-sticky-window-title">
      <span>{t('Sticky')}</span>
      <IconButton icon="close-line" label={t('Close and unpin sticky')} disabled={draft.busy || draft.stale} onClick={() => { void draft.commit(close); }} />
    </header>}
    <textarea aria-label={t('Sticky text')} placeholder={t('Write a quick reminder…')}
      {...(draftControls ? draftControl?.('text', note, t('Sticky text')) : {})}
      ref={(el) => { if (close && el && el.ownerDocument.activeElement === el.ownerDocument.body) el.focus(); }}
      value={draft.text} readOnly={draft.busy} maxLength={ui.maxTextLength}
      onChange={(event) => draft.update(event.target.value)} onKeyDown={(event) => editorKeys(event, draft)} />
    <EditActions ui={ui} draft={draft} convert={convert} draftControls={draftControls} note={note} />
  </div>;
}
