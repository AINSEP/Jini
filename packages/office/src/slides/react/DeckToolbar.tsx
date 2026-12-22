import type { ReactNode } from 'react';
import { DeckActionButton } from './DeckActionButton.js';
import { knownActions, type DeckActionId } from './deck-actions.js';
import { DeckExportMenu } from './DeckExportMenu.js';
import { DeckThemeControl } from './DeckThemeControl.js';
import { DeckTitle } from './DeckTitle.js';
import { useDeckEditor } from './useDeckEditor.js';

const defaultButtons: readonly DeckActionId[] = ['undo', 'fullscreen', 'present', 'deleteDeck'];

export function DeckToolbar({ buttons = defaultButtons, menu, children, useDeckEditorHook = useDeckEditor }: {
  /** Icon buttons, in order. */
  buttons?: readonly DeckActionId[] | undefined;
  /** Entries of the three-dots menu, in order. Defaults to the export formats; `[]` removes it. */
  menu?: readonly DeckActionId[] | undefined;
  /** The host's own controls, placed before the menu. */
  children?: ReactNode;
  useDeckEditorHook?: typeof useDeckEditor;
}) {
  const { fullscreen } = useDeckEditorHook();
  return <header className="jini-office-slide-toolbar" data-fullscreen={fullscreen ? 'true' : undefined}>
    <DeckTitle />
    <div className="jini-office-slide-actions">
      <DeckThemeControl />
      {knownActions(buttons).map((id) => <DeckActionButton key={id} id={id} />)}
      {children}
      <DeckExportMenu items={menu} />
    </div>
  </header>;
}
