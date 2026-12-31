import type { CSSProperties } from 'react';
import { slideSize } from '../../slides.js';
import { SlidePreview } from './SlidePreview.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

/** The selected slide, drawn from the draft when there is one. Its text can be typed over. */
export function DeckStage({ useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { deck, slide, slideIndex, content, draft, pending, editSlide } = useDeckEditorHook();
  const { ui, t, bridge, presenting, view, boxGestures } = useDeckInternalsHook();
  const { pageEntity } = ui;
  const width = view.zoom ? { '--jini-office-slide-zoom-width': `${slideSize.width * view.zoom / 100}px` } as CSSProperties : undefined;
  return <div className="jini-office-slide-stage" style={width} {...pageEntity({ kind: 'slide', id: slide.id,
    parentId: deck.id, page: slideIndex + 1, revision: deck.revision, title: slide.content.title,
  }, !presenting)} role="region" aria-label={t('Slide canvas')}>
    <SlidePreview ui={ui} bridge={bridge.decks} content={content} theme={deck.theme} deck={deck} index={slideIndex}
      typing={{ edit: editSlide, disabled: pending || Boolean(draft?.stale), ...(boxGestures && { boxes: boxGestures }) }} />
    <p className="jini-office-slide-stage-caption">{t('Slide')} {slideIndex + 1} {t('of')} {deck.slides.length}</p>
  </div>;
}
