import { DeckDeleteControl } from './DeckDeleteControl.js';
import { deckActions, type DeckActionId } from './deck-actions.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

/** One built-in action as an icon button. Actions the host cannot perform are not drawn. */
export function DeckActionButton({ id, className, useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  id: DeckActionId; className?: string;
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { deck, fullscreen, canRun, actions } = useDeckEditorHook();
  const { ui, t, run, deleteDeck, onRequestDelete } = useDeckInternalsHook();
  const { IconButton } = ui;
  const disabled = !canRun(id);
  if (id === 'deleteDeck') {
    return <DeckDeleteControl {...(className && { className })} ui={ui} deck={deck} disabled={disabled} deleteDeck={deleteDeck} onRequestDelete={onRequestDelete}
      run={async (work) => { if (canRun(id)) await run(work); }} />;
  }
  const exiting = id === 'fullscreen' && fullscreen;
  return <IconButton {...(className && { className })} disabled={disabled} onClick={() => void actions[id]()}
    label={t(exiting ? 'Exit full screen' : deckActions[id].label)} icon={exiting ? 'fullscreen-exit-line' : deckActions[id].icon} />;
}
