import { slidesHash } from '../../slides.js';
import { DeckActionButton } from './DeckActionButton.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

/** The All decks link, the deck title and its rename button. */
export function DeckTitle({ useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { deck, pending, draft } = useDeckEditorHook();
  const { ui } = useDeckInternalsHook();
  const { useT, IconButton, Glyph } = ui;
  const t = useT();
  return <div className="jini-office-slide-toolbar-title">
    {pending || draft ? <IconButton label={t('All decks')} icon="arrow-left-line" disabled />
      : <a className="jini-office-icon-button" href={slidesHash()} title={t('All decks')} aria-label={t('All decks')}><Glyph name="arrow-left-line" size={16} /></a>}
    <h1>{deck.title}</h1>
    <DeckActionButton id="rename" />
  </div>;
}
