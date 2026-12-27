import type { SlideDeck } from '../../slides.js';
import { deleteSavedDeck, type DeckDeleteControls } from './deck-delete.js';
import type { DocumentsUi } from './ports.js';

export type { DeckDeleteControls } from './deck-delete.js';

export function DeckDeleteControl({ ui, deck, disabled, run, className, deleteDeck, onRequestDelete }: DeckDeleteControls & {
  className?: string;
  ui: Pick<DocumentsUi, 'useT' | 'IconButton'>;
  deck: SlideDeck;
  disabled: boolean;
  run(work: () => Promise<void>): Promise<void>;
}) {
  const t = ui.useT();
  // Existing hosts without a deck deletion endpoint keep their existing toolbar.
  if (!deleteDeck) return null;
  return <ui.IconButton {...(className && { className })} label={t('Delete deck')} icon="delete-bin-line" disabled={disabled}
    onClick={() => void run(() => deleteSavedDeck(deck, { deleteDeck, onRequestDelete }))} />;
}
