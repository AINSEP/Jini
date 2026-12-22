import { isHtmlDeck } from '../../slides.js';
import { DeckActionButton } from './DeckActionButton.js';
import { HtmlSlideFrame } from './HtmlSlide.js';
import { layoutLabels } from './slide-design.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

/** Slide thumbnails with add, move, duplicate and remove. */
export function DeckFilmstrip({ useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { deck, slideIndex, pending, draft, selectSlide } = useDeckEditorHook();
  const { ui, bridge } = useDeckInternalsHook();
  const { useT, pageEntity } = ui;
  const t = useT();
  const designed = isHtmlDeck(deck);
  const disabled = pending || Boolean(draft);
  return <nav className="jini-office-slide-filmstrip" aria-label={t('Deck slides')}>
    <DeckActionButton id="addSlide" className="jini-office-button is-tonal" />
    <ol>
      {deck.slides.map(({ id, content }, position) => <li key={id} {...pageEntity({ kind: 'slide', id, parentId: deck.id, page: position + 1, revision: deck.revision, title: content.title })}>
        <button type="button" disabled={disabled && position !== slideIndex} aria-current={position === slideIndex ? 'step' : undefined}
          aria-label={t('Slide {position} · {title}', { position: position + 1, title: content.title || t('Untitled slide') })}
          onClick={() => selectSlide(id)} className="jini-office-slide-thumbnail">
          <span className="jini-office-slide-thumbnail-number">{position + 1}</span>
          {designed ? <HtmlSlideFrame ui={ui} bridge={bridge.decks} deck={deck} index={position} miniature />
            : <span className="jini-office-slide-thumbnail-cover" data-theme={deck.theme}>
            <small>{t(layoutLabels[content.layout])}</small>
            <strong>{content.title || t('Untitled slide')}</strong>
          </span>}
        </button>
      </li>)}
    </ol>
    <div className="jini-office-slide-actions">
      <DeckActionButton id="moveUp" />
      <DeckActionButton id="moveDown" />
      <DeckActionButton id="duplicateSlide" />
      <DeckActionButton id="removeSlide" />
    </div>
  </nav>;
}
