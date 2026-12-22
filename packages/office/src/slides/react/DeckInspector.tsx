import type { ReactNode } from 'react';
import { SlideInspector } from './SlideInspector.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

/** The selected slide's fields. `children` go below them in the same column, such as `DeckStatus`. */
export function DeckInspector({ children, useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  children?: ReactNode;
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { content, pending, editSlide } = useDeckEditorHook();
  const { ui, bridge } = useDeckInternalsHook();
  return <div className="jini-office-slide-properties">
    <SlideInspector ui={ui} content={content} bridge={bridge} update={editSlide} disabled={pending} />
    {children}
  </div>;
}
