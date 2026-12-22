import { slidesHash, type DeckDeleteRequest, type SlideDeck } from '../../slides.js';

export interface DeckDeleteControls {
  /** The host binds this operation to its current workspace. */
  deleteDeck?: ((target: Omit<DeckDeleteRequest, 'workspaceId'>) => Promise<void>) | undefined;
  onRequestDelete?: ((deck: SlideDeck) => Promise<boolean>) | undefined;
}

export async function deleteSavedDeck(deck: SlideDeck, { deleteDeck, onRequestDelete }: DeckDeleteControls) {
  if (!deleteDeck) return;
  const { id: deckId, revision: expectedRevision } = deck;
  // A denial leaves the saved deck and editor route intact.
  if (onRequestDelete && await onRequestDelete(deck) !== true) return;
  await deleteDeck({ deckId, expectedRevision });
  location.hash = slidesHash();
}
