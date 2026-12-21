import { createRoot } from 'react-dom/client';
import { NotesPage } from './NotesPage.js';
import type { NotesOperations } from '../wire.js';
import type { NotesUi } from './ports.js';

export { Backlinks } from './Backlinks.js';
export { NoteEditor } from './NoteEditor.js';
export { NoteLinks } from './NoteLinks.js';
export { NotesPage } from './NotesPage.js';
export { QuickNoteDetails } from './QuickNoteDetails.js';
export { TaskArtifactDraft } from './TaskArtifactDraft.js';
export type { NotesUi } from './ports.js';
export type { NotesOperations } from '../wire.js';

export function mountNotes({ root, bridge, ui }: { root: HTMLElement; bridge: NotesOperations; ui: NotesUi }) {
  const view = createRoot(root);
  view.render(<NotesPage bridge={bridge} ui={ui} />);
  return () => view.unmount();
}
