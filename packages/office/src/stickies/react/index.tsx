import type { Root } from 'react-dom/client';
import { StickiesBoard } from './StickiesBoard.js';
import { StickyWindow } from './StickyWindow.js';
import type { StickyBoardUi, StickyEditorUi, StickyReadUi, StickyWindowPort } from './ports.js';

export { StickiesBoard, StickyWindow };
export type { StickyBoardUi, StickyWindowPort } from './ports.js';

type Mount = { root: HTMLElement; onError?: ((error: unknown) => void) | undefined } & (
  { mode: 'board'; ui: StickyBoardUi; focusId?: string | undefined } |
  { mode: 'window'; ui: StickyEditorUi & StickyReadUi; bridge: StickyWindowPort }
);

// Plain DOM, because React is what failed to start.
function failureNotice(root: HTMLElement, error: unknown) {
  const notice = root.ownerDocument.createElement('p');
  notice.setAttribute('role', 'alert');
  notice.textContent = `Stickies could not be shown: ${error instanceof Error ? error.message : String(error)}`;
  root.replaceChildren(notice);
  return notice;
}

// react-dom/client reads the DOM globals once, as it loads. Loading it on the first mount lets this
// entry be imported before a DOM exists (server render, tests, a desktop main process).
export function mountStickies(input: Mount) {
  let view: Root | undefined;
  let notice: HTMLElement | undefined;
  let done = false;
  void import('react-dom/client').then(({ createRoot }) => {
    // Unmounted before react-dom arrived.
    if (done) return;
    view = createRoot(input.root);
    view.render(input.mode === 'board'
      ? <StickiesBoard ui={input.ui} focusId={input.focusId} />
      : <StickyWindow bridge={input.bridge} ui={input.ui} />);
  }).catch((error: unknown) => {
    if (done) return;
    notice = failureNotice(input.root, error);
    input.onError?.(error);
  });
  return () => { done = true; view?.unmount(); notice?.remove(); };
}
