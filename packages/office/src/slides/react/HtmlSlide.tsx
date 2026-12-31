import type { DocumentsUi } from './ports.js';
import { useEffect, useRef, useState } from 'react';
import { slideContent, slideSize, type DecksBridge, type SlideContent, type SlideDeck } from '../../slides.js';
import { slideError } from './live-decks.js';

const previews = new WeakMap<DecksBridge, Map<string, Promise<string>>>();

export function preview(bridge: DecksBridge, id: string, revision: number, slideId: string, draft?: SlideContent | undefined,
  { editable = false, boxes = false }: { editable?: boolean; boxes?: boolean } = {}) {
  const request = () => bridge.request({ type: 'preview', id, revision, slideId, draft, ...(editable && { editable }), ...(boxes && { boxes }) });
  if (draft) return request();
  const key = `${id}:${revision}:${slideId}${editable ? ':editable' : ''}${boxes ? ':boxes' : ''}`;
  const cache = previews.get(bridge) ?? new Map<string, Promise<string>>();
  previews.set(bridge, cache);
  const cached = cache.get(key);
  if (cached) return cached;
  if (cache.size >= 18) cache.delete(cache.keys().next().value!);
  const pending = request().catch((error: unknown) => { if (cache.get(key) === pending) cache.delete(key); throw error; });
  cache.set(key, pending);
  return pending;
}

export function useSlideFrame(lazy: boolean) {
  const box = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(!lazy);
  useEffect(() => {
    if (!box.current) return;
    const size = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    size.observe(box.current);
    const visibility = lazy ? new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting))) : undefined;
    visibility?.observe(box.current);
    return () => { size.disconnect(); visibility?.disconnect(); };
  }, [lazy]);
  return { box, width, visible };
}

function usePreviewDocument(bridge: DecksBridge, { id, revision, slideId }: { id: string; revision: number; slideId: string },
  visible: boolean, draft?: SlideContent | undefined) {
  const [result, setResult] = useState<{ html?: string; error?: string }>({});
  useEffect(() => {
    if (!visible) return;
    let active = true;
    const parsed = draft && slideContent.safeParse(draft);
    if (parsed && !parsed.success) return;
    const timer = window.setTimeout(() => {
      void preview(bridge, id, revision, slideId, parsed ? parsed.data : undefined).then((html) => {
        if (active) setResult({ html });
      }).catch((error: unknown) => {
        if (active) setResult({ error: slideError(error, 'Could not render this slide.') });
      });
    }, draft ? 300 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [bridge, id, revision, slideId, draft, visible]);
  return result;
}

function FrameContents({ ui, html, error, width, label, miniature }: {
  html?: string; error?: string; width: number; label: string; miniature: boolean;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  if (html && width > 0) return <iframe sandbox="" inert title={label} tabIndex={-1} srcDoc={html}
    style={{ width: slideSize.width, height: slideSize.height, transform: `scale(${width / slideSize.width})` }} />;
  if (miniature) return <span className="jini-office-slide-html-status">{label}</span>;
  return <span className="jini-office-slide-html-status" role={error ? 'alert' : 'status'}>{error ? t(error) : t('Rendering slide…')}</span>;
}

function slideLabel(draft: string | undefined, saved: string) { return draft || saved; }

export function HtmlSlideFrame({ ui, useSlideFrameHook = useSlideFrame, usePreviewDocumentHook = usePreviewDocument, bridge, deck, index, draft, miniature = false }: {
  bridge: DecksBridge; deck: SlideDeck; index: number; draft?: SlideContent | undefined; miniature?: boolean;
} & { ui: DocumentsUi; useSlideFrameHook?: typeof useSlideFrame; usePreviewDocumentHook?: typeof usePreviewDocument }) {
  const { useT } = ui;
  const t = useT();
  const { box, width, visible } = useSlideFrameHook(miniature);
  const { id, revision } = deck;
  const slide = deck.slides[index]!;
  const result = usePreviewDocumentHook(bridge, { id, revision, slideId: slide.id }, visible, draft);
  const label = slideLabel(draft?.title, slide.content.title) || t('Untitled slide');
  const named = result.html && !miniature;
  return <span ref={box} className="jini-office-slide-html" role={named ? 'img' : undefined} aria-label={named ? label : undefined}>
    {visible && <FrameContents ui={ui} {...result} width={width} label={label} miniature={miniature} />}
  </span>;
}
