import type { Root } from 'react-dom/client';
import { StickiesBoard } from './StickiesBoard.js';
import { StickyWindow } from './StickyWindow.js';
import type { StickyBoardUi, StickyEditorUi, StickyReadUi, StickyWindowPort } from './ports.js';

export { StickiesBoard, StickyWindow };
export type { StickyBoardUi, StickyWindowPort } from './ports.js';

type Mount = { root: HTMLElement } & (
  { mode: 'board'; ui: StickyBoardUi; focusId?: string | undefined } |
  { mode: 'window'; ui: StickyEditorUi & StickyReadUi; bridge: StickyWindowPort }
);

// react-dom/client reads the DOM globals once, as it loads. Loading it on the first mount lets this
// entry be imported before a DOM exists (server render, tests, a desktop main process).
export function mountStickies(input: Mount) {
  let view: Root | undefined;
  let done = false;
  void import('react-dom/client').then(({ createRoot }) => {
    // Unmounted before react-dom arrived.
    if (done) return;
    view = createRoot(input.root);
    view.render(input.mode === 'board'
      ? <StickiesBoard ui={input.ui} focusId={input.focusId} />
      : <StickyWindow bridge={input.bridge} ui={input.ui} />);
  });
  return () => { done = true; view?.unmount(); };
}
