import type { ReactNode } from 'react';
import { DeckActionButton } from './DeckActionButton.js';
import { knownActions, type DeckActionId } from './deck-actions.js';
import { DeckExportMenu } from './DeckExportMenu.js';
import { DeckThemeControl } from './DeckThemeControl.js';
import { DeckTitle } from './DeckTitle.js';
import { useDeckEditor } from './useDeckEditor.js';

const defaultButtons: readonly DeckActionId[] = ['undo', 'fullscreen', 'present'];
const defaultMenu: readonly DeckActionId[] = ['exportPptx', 'exportPdf', 'exportPng', 'deleteDeck'];
const deleteButton: readonly DeckActionId[] = [...defaultButtons, 'deleteDeck'];

/** A host that names either list keeps delete as a button, so its own arrangement does not lose it. */
function arrangement(buttons: readonly DeckActionId[] | undefined, menu: readonly DeckActionId[] | undefined) {
  if (!buttons && !menu) return { buttons: defaultButtons, menu: defaultMenu };
  return { buttons: buttons ?? deleteButton, menu };
}

export function DeckToolbar({ buttons, menu, children, useDeckEditorHook = useDeckEditor }: {
  /** Icon buttons, in order. */
  buttons?: readonly DeckActionId[] | undefined;
  /** Entries of the three-dots menu, in order. Defaults to the export formats, plus delete when `buttons` is also omitted; `[]` removes it. */
  menu?: readonly DeckActionId[] | undefined;
  /** The host's own controls, placed before the menu. */
  children?: ReactNode;
  useDeckEditorHook?: typeof useDeckEditor;
}) {
  const { fullscreen } = useDeckEditorHook();
  const shown = arrangement(buttons, menu);
  return <header className="jini-office-slide-toolbar" data-fullscreen={fullscreen ? 'true' : undefined}>
    <DeckTitle />
    <div className="jini-office-slide-actions">
      <DeckThemeControl />
      {knownActions(shown.buttons).map((id) => <DeckActionButton key={id} id={id}
        {...(id === 'present' && { className: 'jini-office-button is-primary' })} />)}
      {children}
      <DeckExportMenu items={shown.menu} />
    </div>
  </header>;
}
