import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { NotesOperations } from '../wire.js';
import { dropFailedDraft, failedDrafts, subscribeFailedDrafts, trackLeftSave, type UnsavedNote } from './left-saves.js';
import type { NotesUi } from './ports.js';
import type { LeftDraft } from './useNoteSaving.js';

export type { UnsavedNote };

/** Drafts whose save failed after their editor closed, and the one opened again. */
export function useUnsavedNotes({ bridge, route }: { bridge: NotesOperations | undefined; route: string | undefined }) {
  const subscribe = useCallback((listener: () => void) => subscribeFailedDrafts(bridge, listener), [bridge]);
  const read = () => failedDrafts(bridge);
  const failed = useSyncExternalStore(subscribe, read, read);
  const [open, setOpen] = useState<{ note: UnsavedNote; route: string | undefined }>();
  // Moving to another page closes the reopened editor, which saves or reports the draft again. It is
  // forgotten here so that coming back does not reopen the older text.
  useLayoutEffect(() => { setOpen((current) => current && current.route === route ? current : undefined); }, [route]);
  const discard = (key: number) => dropFailedDraft(bridge, key);
  return {
    failed,
    restored: open && open.route === route ? open.note : undefined,
    onLeave: (saving: Promise<void>, left: LeftDraft) => { if (bridge) trackLeftSave(bridge, saving, left); },
    restore: (note: UnsavedNote) => { discard(note.key); setOpen({ note, route }); },
    discard,
    close: () => setOpen(undefined),
  };
}

function failureText({ problem, ui, t }: { problem: unknown; ui: NotesUi; t: ReturnType<NotesUi['useT']> }) {
  // A save that ran out of time may still have worked, so only a real failure says "not saved".
  if (problem instanceof Error && 'code' in problem && problem.code === 'OFFICE_SAVE_TIMEOUT') return t(problem.message);
  return `${t('Your last note changes were not saved.')} ${t(ui.notesError({ error: problem }))}`;
}

export function UnsavedNotes({ ui, unsaved }: { ui: NotesUi; unsaved: ReturnType<typeof useUnsavedNotes> }) {
  const t = ui.useT();
  // Only one reopened draft at a time, so opening another cannot drop it.
  const busy = Boolean(unsaved.restored);
  return <>{unsaved.failed.map((note, index) => {
    const title = note.draft.title || t('New note');
    const name = unsaved.failed.length > 1 ? `${title} (${index + 1})` : title;
    return <div role="alert" key={note.key}>
      <p>{title}: {failureText({ problem: note.problem, ui, t })}</p>
      <button type="button" className="jini-office-button" disabled={busy}
        aria-label={`${t('Open unsaved draft')} ${name}`} onClick={() => unsaved.restore(note)}>{t('Open unsaved draft')}</button>
      {' '}<button type="button" className="jini-office-button" aria-label={`${t('Discard unsaved draft')} ${name}`}
        onClick={() => unsaved.discard(note.key)}>{t('Discard unsaved draft')}</button>
    </div>;
  })}</>;
}
