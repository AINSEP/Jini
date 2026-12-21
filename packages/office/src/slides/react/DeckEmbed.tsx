import type { DocumentsUi } from './ports.js';
import { useState } from 'react';
import { type DecksBridge, type SlideDeck } from '../../slides.js';
import { slideError, useDeck } from './live-decks.js';
import { slidesHash } from '../../slides.js';
import { SlidePreview } from './SlidePreview.js';

export function SlideNav({ ui, index, count, select }: { index: number; count: number; select: (index: number) => void } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <div className="jini-office-slide-nav" aria-label={t('Slide navigation')}>
    <button type="button" className="jini-office-button" disabled={index <= 0} onClick={() => select(index - 1)}>{t('Previous')}</button>
    <span aria-live="polite">{index + 1} / {count}</span>
    <button type="button" className="jini-office-button" disabled={index + 1 >= count} onClick={() => select(index + 1)}>{t('Next')}</button>
  </div>;
}

function EmbeddedSlides({ ui, deck, bridge, allowUndo, onWrite }: {
  deck: SlideDeck; bridge: DecksBridge; allowUndo: boolean; onWrite: (deck: SlideDeck) => void;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const [selected, setSelected] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const index = Math.min(selected, deck.slides.length - 1);
  const undo = async () => {
    setPending(true);
    setError('');
    try { onWrite(await ui.editDeck({ type: 'undo', id: deck.id, revision: deck.revision })); }
    catch (problem) { setError(slideError(problem, 'Could not undo the deck change.')); }
    finally { setPending(false); }
  };
  return <>
    <SlidePreview ui={ui} bridge={bridge} content={deck.slides[index]!.content} theme={deck.theme} deck={deck} index={index} />
    <div className="jini-office-slide-embed-controls">
      <SlideNav ui={ui} index={index} count={deck.slides.length} select={setSelected} />
      <a className="jini-office-button" href={slidesHash(deck.slug ?? deck.id)}>{t('Open in Slides')}</a>
      {allowUndo && <button type="button" className="jini-office-button" onClick={() => void undo()} disabled={pending || !deck.canUndo}>{t('Undo deck change')}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </>;
}

function DeckEmbedStatus({ ui, available, error }: { available: boolean; error: string } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  if (error) return <p role="alert">{error}</p>;
  return <p role="status">{available ? t('Opening deck…') : t('Slides are unavailable.')}</p>;
}

export function DeckEmbed({ ui, useDeckHook = useDeck, deckId, title, allowUndo, bridge }: { bridge?: DecksBridge; deckId: string; title?: string; allowUndo?: boolean } & { ui: DocumentsUi; useDeckHook?: typeof useDeck }) {
  const { useT } = ui;
  const t = useT();
  const { deck, error, setWritten } = useDeckHook(ui, bridge, deckId);
  return <section className="jini-office-slide-embed">
    <h3>{deck?.title ?? title ?? t('Slide deck')}</h3>
    {deck && bridge
      ? <EmbeddedSlides ui={ui} key={deckId} deck={deck} bridge={bridge} allowUndo={Boolean(allowUndo)} onWrite={setWritten} />
      : <DeckEmbedStatus ui={ui} available={Boolean(bridge)} error={error} />}
  </section>;
}
