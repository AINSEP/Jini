import { createRoot } from 'react-dom/client';
import { StickiesBoard } from './StickiesBoard.js';
import { StickyWindow } from './StickyWindow.js';
import type { StickyBoardUi, StickyEditorUi, StickyReadUi, StickyWindowPort } from './ports.js';

export { StickiesBoard, StickyWindow };
export type { StickyBoardUi, StickyWindowPort } from './ports.js';

type Mount = { root: HTMLElement } & (
  { mode: 'board'; ui: StickyBoardUi; focusId?: string | undefined } |
  { mode: 'window'; ui: StickyEditorUi & StickyReadUi; bridge: StickyWindowPort }
);

export function mountStickies(input: Mount) {
  const view = createRoot(input.root);
  view.render(input.mode === 'board'
    ? <StickiesBoard ui={input.ui} focusId={input.focusId} />
    : <StickyWindow bridge={input.bridge} ui={input.ui} />);
  return () => view.unmount();
}
