import { slidesHash, type DeckDeleteRequest, type SlideDeck } from '../../slides.js';
import type { DocumentsUi } from './ports.js';

export interface DeckDeleteControls {
  /** The host binds this operation to its current workspace. */
  deleteDeck?: ((target: Omit<DeckDeleteRequest, 'workspaceId'>) => Promise<void>) | undefined;
  onRequestDelete?: ((deck: SlideDeck) => Promise<boolean>) | undefined;
}

export function DeckDeleteControl({ ui, deck, disabled, run, deleteDeck, onRequestDelete }: DeckDeleteControls & {
  ui: Pick<DocumentsUi, 'useT' | 'IconButton'>;
  deck: SlideDeck;
  disabled: boolean;
  run(work: () => Promise<void>): Promise<void>;
}) {
  const t = ui.useT();
  // Existing hosts without a deck deletion endpoint keep their existing toolbar.
  if (!deleteDeck) return null;
  return <ui.IconButton label={t('Delete deck')} icon="delete-bin-line" disabled={disabled}
    onClick={() => void run(async () => {
      const { id: deckId, revision: expectedRevision } = deck;
      // A denial leaves the saved deck and editor route intact.
      if (onRequestDelete && await onRequestDelete(deck) !== true) return;
      await deleteDeck({ deckId, expectedRevision });
      location.hash = slidesHash();
    })} />;
}
