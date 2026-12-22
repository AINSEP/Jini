import { useState } from 'react';
import type { NotesUi } from './ports.js';
import type { LeftDraft } from './useNoteSaving.js';

export type UnsavedNote = LeftDraft & { key: number; problem: unknown };

let sequence = 0;

/** Drafts whose save failed after their editor closed. This is the only copy of that text. */
export function useUnsavedNotes({ route }: { route: string | undefined }) {
  const [failed, setFailed] = useState<UnsavedNote[]>([]);
  const [open, setOpen] = useState<{ note: UnsavedNote; route: string | undefined }>();
  const drop = (key: number) => setFailed((all) => all.filter((note) => note.key !== key));
  return {
    failed,
    // Moving to another page closes the reopened editor, which saves or reports the draft again.
    restored: open && open.route === route ? open.note : undefined,
    onLeave: (saving: Promise<void>, left: LeftDraft) => {
      saving.catch((problem: unknown) => setFailed((all) => [...all, { ...left, key: ++sequence, problem }]));
    },
    restore: (note: UnsavedNote) => { drop(note.key); setOpen({ note, route }); },
    discard: drop,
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
  return <>{unsaved.failed.map((note) => <div role="alert" key={note.key}>
    <p>{note.draft.title || t('New note')}: {failureText({ problem: note.problem, ui, t })}</p>
    <button type="button" className="jini-office-button" disabled={busy} onClick={() => unsaved.restore(note)}>{t('Open unsaved draft')}</button>
    {' '}<button type="button" className="jini-office-button" onClick={() => unsaved.discard(note.key)}>{t('Discard unsaved draft')}</button>
  </div>)}</>;
}
