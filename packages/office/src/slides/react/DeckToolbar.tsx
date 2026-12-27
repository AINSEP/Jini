import type { ReactNode } from 'react';
import { ToolRow, type ToolItem } from '../../chrome/rows.js';
import { DeckActionButton } from './DeckActionButton.js';
import { knownActions, type DeckActionId } from './deck-actions.js';
import { DeckExportMenu } from './DeckExportMenu.js';
import { DeckMenuBar } from './DeckMenuBar.js';
import { DeckThemeControl } from './DeckThemeControl.js';
import { DeckTitle } from './DeckTitle.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

const defaultButtons: readonly DeckActionId[] = ['undo', 'fullscreen', 'present'];
const defaultMenu: readonly DeckActionId[] = ['exportPptx', 'exportPdf', 'exportPng', 'deleteDeck'];
const deleteButton: readonly DeckActionId[] = [...defaultButtons, 'deleteDeck'];

/** A host that names either list keeps delete as a button, so its own arrangement does not lose it. */
function arrangement(buttons: readonly DeckActionId[] | undefined, menu: readonly DeckActionId[] | undefined) {
  if (!buttons && !menu) return { buttons: defaultButtons, menu: defaultMenu };
  return { buttons: buttons ?? deleteButton, menu };
}

const exportIds: readonly DeckActionId[] = ['exportPptx', 'exportPdf', 'exportPng'];

/** The menu row, then one row of tools that never wraps: what does not fit moves into "More tools". */
export function DeckToolbar({ buttons, menu, children, menuRowButtons, useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  /** Icon buttons, in order. */
  buttons?: readonly DeckActionId[] | undefined;
  /** Entries of the three-dots menu, in order. Defaults to the export formats, plus delete when `buttons` is also omitted; `[]` removes it. */
  menu?: readonly DeckActionId[] | undefined;
  /** The host's own controls, placed before the menu. */
  children?: ReactNode;
  /** The host's own small icon buttons at the end of the menu row. */
  menuRowButtons?: ReactNode;
  useDeckEditorHook?: typeof useDeckEditor;
  useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { fullscreen } = useDeckEditorHook();
  const { t } = useDeckInternalsHook();
  const shown = arrangement(buttons, menu);
  const ids = knownActions(shown.buttons);
  // A closing Present stays beside the menu, so a narrow row can never move it out of sight.
  const trailing = ids.at(-1) === 'present' ? ids.slice(-1) : [];
  const inRow = ids.slice(0, ids.length - trailing.length);
  const button = (id: DeckActionId) => <DeckActionButton key={id} id={id}
    className={id === 'present' ? 'jini-office-button is-primary jini-office-chrome-icon' : 'jini-office-chrome-icon'} />;
  const items: ToolItem[] = [
    { key: 'theme', node: <DeckThemeControl /> },
    ...(inRow.length ? [{ key: 'theme-end', separator: true }] : []),
    ...inRow.map((id) => ({ key: id, node: button(id) })),
  ];
  return <header className="jini-office-slide-toolbar" data-fullscreen={fullscreen ? 'true' : undefined}>
    <div className="jini-office-slide-menubar">
      <DeckTitle />
      <DeckMenuBar offered={new Set([...ids, ...(shown.menu ?? exportIds)])}>{menuRowButtons}</DeckMenuBar>
    </div>
    <div className="jini-office-chrome-toolbar jini-office-slide-tools jini-office-slide-actions">
      <ToolRow label={t('Slide tools')} moreLabel={t('More tools')} items={items} />
      {trailing.map(button)}
      {children}
      <DeckExportMenu items={shown.menu} />
    </div>
  </header>;
}
