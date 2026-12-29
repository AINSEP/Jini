import { useLayoutEffect, type KeyboardEvent, type ReactNode } from 'react';
import { SlideInspector } from './SlideInspector.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

/** The selected slide's fields. `children` go below them in the same column, such as `DeckStatus`. */
export function DeckInspector({ children, useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  children?: ReactNode;
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { content, pending, editSlide, changeLayout } = useDeckEditorHook();
  const { ui, bridge, details } = useDeckInternalsHook();
  const { registerPanel } = details;
  useLayoutEffect(() => registerPanel(), [registerPanel]);
  // Lying over the slide, the panel closes with Escape like any overlay.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !details.narrow || !details.toggleable || details.locked) return;
    event.preventDefault();
    event.stopPropagation();
    const editor = event.currentTarget.closest('.jini-office-slides-editor');
    details.toggle();
    editor?.querySelector<HTMLElement>('.jini-office-slide-menus [aria-pressed]')?.focus();
  };
  return <div className="jini-office-slide-properties" onKeyDown={onKeyDown}>
    <SlideInspector ui={ui} content={content} bridge={bridge} update={editSlide} changeLayout={changeLayout} disabled={pending} />
    {children}
  </div>;
}
