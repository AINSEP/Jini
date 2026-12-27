import { useState } from 'react';
import { isHtmlDeck, type SlideDeck } from '../../slides.js';
import { DeckActionButton } from './DeckActionButton.js';
import { HtmlSlideFrame } from './HtmlSlide.js';
import { layoutLabels } from './slide-design.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

type Move = { id: string; position: number; revision: number };

/** The order to show while a dragged slide is being saved. A newer or failed save shows the deck's own. */
function shownSlides({ slides, revision }: SlideDeck, move: Move | undefined) {
  if (!move || move.revision !== revision) return slides;
  const shown = slides.filter(({ id }) => id !== move.id);
  shown.splice(move.position - 1, 0, ...slides.filter(({ id }) => id === move.id));
  return shown;
}

/** Slide thumbnails with add, move, duplicate and remove. */
export function DeckFilmstrip({ useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { deck, slide, pending, draft, selectSlide, moveSlideTo } = useDeckEditorHook();
  const { ui, t, bridge, view } = useDeckInternalsHook();
  const { pageEntity, SlideSorter } = ui;
  const [move, setMove] = useState<Move>();
  const designed = isHtmlDeck(deck);
  const disabled = pending || Boolean(draft);
  const slides = shownSlides(deck, move);
  const name = (title: string, position: number) => t('Slide {position} · {title}', { position: position + 1, title: title || t('Untitled slide') });
  const entity = (position: number) => {
    const { id, content } = slides[position]!;
    return pageEntity({ kind: 'slide', id, parentId: deck.id, page: position + 1, revision: deck.revision, title: content.title });
  };
  const face = (position: number) => {
    const { id, content } = slides[position]!;
    return <>
      <span className="jini-office-slide-thumbnail-number">{position + 1}</span>
      {designed ? <HtmlSlideFrame ui={ui} bridge={bridge.decks} deck={deck} index={deck.slides.findIndex((saved) => saved.id === id)} miniature />
        : <span className="jini-office-slide-thumbnail-cover" data-theme={deck.theme}>
        <small>{t(layoutLabels[content.layout])}</small>
        <strong>{content.title || t('Untitled slide')}</strong>
      </span>}
    </>;
  };
  const thumbnail = (position: number) => {
    const { id, content } = slides[position]!;
    const current = id === slide.id;
    return <button type="button" disabled={disabled && !current} aria-current={current ? 'step' : undefined}
      aria-label={name(content.title, position)} onClick={() => selectSlide(id)} className="jini-office-slide-thumbnail">
      {face(position)}
    </button>;
  };
  const moveTo = async (id: string, position: number) => {
    setMove({ id, position, revision: deck.revision });
    await moveSlideTo(id, position);
    setMove(undefined);
  };
  if (!view.filmstrip) return null;
  return <nav className="jini-office-slide-filmstrip" aria-label={t('Deck slides')}>
    <DeckActionButton id="addSlide" className="jini-office-button is-tonal" />
    {SlideSorter ? <SlideSorter label={t('Deck slides')} disabled={disabled} translate={t}
      items={slides.map(({ id, content }, position) => ({ id, label: name(content.title, position) }))}
      onMove={(id, position) => void moveTo(id, position)}
      renderItem={(id) => {
        const position = slides.findIndex((shown) => shown.id === id);
        return <div {...entity(position)}>{thumbnail(position)}</div>;
      }}
      renderPreview={(id) => <span className="jini-office-slide-thumbnail">{face(slides.findIndex((shown) => shown.id === id))}</span>} />
      : <ol>{slides.map(({ id }, position) => <li key={id} {...entity(position)}>{thumbnail(position)}</li>)}</ol>}
    <div className="jini-office-slide-actions">
      <DeckActionButton id="moveUp" />
      <DeckActionButton id="moveDown" />
      <DeckActionButton id="duplicateSlide" />
      <DeckActionButton id="removeSlide" />
    </div>
  </nav>;
}
