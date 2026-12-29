import type { DocumentsUi } from './ports.js';
import { useEffect, useRef, useState } from 'react';
import { isHtmlDeck, type DecksBridge, type DeckTheme, type SlideContent, type SlideDeck } from '../../slides.js';
import { CanvasTyping } from './CanvasTyping.js';
import { EditableHtmlSlide, type SlideTyping } from './EditableHtmlSlide.js';
import { HtmlSlideFrame } from './HtmlSlide.js';
import { assetKey, readAsset } from './slide-assets.js';
import { drawScene, layoutLabels, makeScene, slideHeight, slideWidth, type SlideAsset } from './slide-design.js';
import { slideError } from './live-decks.js';

function useSlideAsset(ui: DocumentsUi, key: string) {
  const [state, setState] = useState<{ key: string; asset?: SlideAsset; error?: string }>();
  useEffect(() => {
    if (!key) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void readAsset(ui.slideAssets, key).then((asset) => {
        if (active) setState({ key, asset });
      }).catch((error: unknown) => {
        if (active) setState({ key, error: slideError(error, 'Could not load the linked asset.') });
      });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [key, ui]);
  return state?.key === key ? state : undefined;
}

function chartDescription(name: string, chart?: SlideAsset['chart']) {
  return chart ? [name, chart.series, ...chart.points.map(({ label, value }) => `${label}, ${value}`)].join('. ') : name;
}

function slideDescription(content: SlideContent, chart?: SlideAsset['chart']) {
  const name = content.title || layoutLabels[content.layout];
  switch (content.layout) {
    case 'title': return [name, content.subtitle].filter(Boolean).join('. ');
    case 'bullets': return [name, ...content.bullets].filter(Boolean).join('. ');
    case 'image': return [name, content.image?.alt].filter(Boolean).join('. ');
    case 'two-column': return [name, content.left.heading, content.left.text, content.right.heading, content.right.text].filter(Boolean).join('. ');
    case 'chart': return chartDescription(name, chart);
    case 'html': return name;
  }
}

function SlideAssetMessages({ t, state, loading }: { t: ReturnType<DocumentsUi['useT']>; state: { error?: string | undefined } | undefined; loading: boolean }) {
  return <>
    {state?.error && <p className="jini-office-slide-asset-message" role="alert">{state.error}</p>}
    {loading && <p className="jini-office-slide-asset-message" role="status">{t('Loading linked asset…')}</p>}
  </>;
}

function StructuredSlidePreview({ ui, useSlideAssetHook = useSlideAsset, bridge, content, theme, previewOnly, typing }: {
  bridge: DecksBridge; content: SlideContent; theme: DeckTheme; previewOnly?: boolean | undefined; typing?: SlideTyping | undefined;
} & { ui: DocumentsUi; useSlideAssetHook?: typeof useSlideAsset }) {
  const { useT } = ui;
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const key = assetKey(content);
  const state = useSlideAssetHook(ui, key);
  const asset = state?.asset;
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (context) drawScene(makeScene(context, content, theme, asset ?? {}));
  }, [content, theme, asset]);
  const drawing = <canvas ref={canvas} width={slideWidth} height={slideHeight} role="img" aria-label={slideDescription(content, asset?.chart)} />;
  return <div className="jini-office-slide-preview">
    {typing ? <CanvasTyping ui={ui} content={content} theme={theme} typing={typing}>{drawing}</CanvasTyping> : drawing}
    {!previewOnly && <SlideAssetMessages t={t} state={state} loading={Boolean(key) && !state} />}
  </div>;
}

/** Read-only and inert unless `typing` is given, which only the editor's stage does. */
export function SlidePreview({ ui, bridge, content, theme, deck, index = 0, previewOnly, miniature, typing }: {
  bridge: DecksBridge; content: SlideContent; theme: DeckTheme; deck?: SlideDeck; index?: number; miniature?: boolean | undefined; previewOnly?: boolean | undefined;
  typing?: SlideTyping | undefined;
} & { ui: DocumentsUi }) {
  const slide = deck?.slides[index];
  if (deck && slide && (content.layout === 'html' || isHtmlDeck(deck))) {
    return <div className="jini-office-slide-preview">{typing
      ? <EditableHtmlSlide ui={ui} key={slide.id} bridge={bridge} deck={deck} index={index} content={content} typing={typing} />
      : <HtmlSlideFrame ui={ui} key={slide.id} bridge={bridge} deck={deck} index={index} miniature={miniature ?? false}
        draft={content === slide.content ? undefined : content} />}</div>;
  }
  return <StructuredSlidePreview ui={ui} bridge={bridge} content={content} theme={theme} previewOnly={previewOnly} typing={typing} />;
}
