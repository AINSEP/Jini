import type { DocumentsUi } from './ports.js';
import { BoxLayer } from './BoxLayer.js';
import { useState, type SyntheticEvent } from 'react';
import { slideSize, type DecksBridge, type SlideContent, type SlideDeck } from '../../slides.js';
import { HtmlSlideFrame, useSlideFrame } from './HtmlSlide.js';
import { bindSlideFrame } from './bind-slide-frame.js';
import { useDrawnSlide, type SlideTyping } from './useDrawnSlide.js';
import { useSlideBoxes } from './useSlideBoxes.js';
import { useTypingLayer } from './useTypingLayer.js';
import { OpenTypingField, TypingFrame, TypingPlaces, type Frame } from './TypingViews.js';

export type { SlideTyping } from './useDrawnSlide.js';

type Props = {
  bridge: DecksBridge; deck: SlideDeck; index: number; content: SlideContent; typing: SlideTyping;
  ui: DocumentsUi;
  useSlideFrameHook?: typeof useSlideFrame;
  useTypingLayerHook?: typeof useTypingLayer;
  useDrawnSlideHook?: typeof useDrawnSlide;
  useSlideBoxesHook?: typeof useSlideBoxes;
};

/**
 * The selected HTML slide with its text open to typing. The frame is same-origin so the editor can reach its text,
 * and never allows scripts. It is replaced only when the slide changes from outside, so typing keeps the caret.
 * Where a browser cannot type inside such a frame, the editor lays its own input over the text instead.
 */
export function EditableHtmlSlide({ ui, useSlideFrameHook = useSlideFrame, useTypingLayerHook = useTypingLayer,
  useDrawnSlideHook = useDrawnSlide, useSlideBoxesHook = useSlideBoxes, bridge, deck, index, content, typing }: Props) {
  const { useT } = ui;
  const t = useT();
  const { box, width } = useSlideFrameHook(false);
  const layer = useTypingLayerHook(width);
  const { frame, error, shown, live } = useDrawnSlideHook({ bridge, deck, index, content, typing, width, onDrawn: layer.reset });
  const boxes = useSlideBoxesHook({ gestures: typing.boxes, width, onChanged: layer.boxesChanged });
  const [readOnly, setReadOnly] = useState(false);

  function bind(event: SyntheticEvent<HTMLIFrameElement>, loaded: Frame) {
    const doc = event.currentTarget.contentDocument;
    if (!doc) {
      setReadOnly(true);
      return;
    }
    layer.attach(bindSlideFrame({ doc, loaded, shown, live, overlaid: layer.overlaid, openRun: layer.openRun, bindBoxes: boxes.bind }));
  }

  const draft = content === deck.slides[index]!.content ? undefined : content;
  if (readOnly) return <HtmlSlideFrame ui={ui} bridge={bridge} deck={deck} index={index} draft={draft} />;
  const label = content.title || t('Untitled slide');
  const scale = width / slideSize.width;
  return <span ref={box} className="jini-office-slide-html is-typing" role="group" aria-label={label}
    onClick={(event) => { if (event.target === event.currentTarget) boxes.clear(); }}>
    <TypingFrame t={t} frame={frame} width={width} label={label} overlaid={layer.overlaid} error={error} onLoad={bind} />
    {frame && error && <span className="jini-office-slide-typing-error" role="alert">{t(error)}</span>}
    <BoxLayer t={t} boxes={boxes} places={layer.places} overlaid={layer.overlaid} scale={scale} disabled={typing.disabled}>
      <TypingPlaces t={t} places={layer.places} scale={scale} disabled={typing.disabled} onOpen={layer.openRun} onPick={boxes.pickAt} />
    </BoxLayer>
    <OpenTypingField t={t} field={layer.field} onType={layer.type} onClose={layer.close} />
  </span>;
}
