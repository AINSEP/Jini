import type { DocumentsUi } from './ports.js';
import { useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';
import { slideContent, slideSize, type DecksBridge, type SlideContent, type SlideDeck } from '../../slides.js';
import { HtmlSlideFrame, preview, useSlideFrame } from './HtmlSlide.js';
import { slideError } from './live-decks.js';
import { bindSlideTyping, type TypingRun, type TypingTarget } from './slide-typing.js';
import { TypingField } from './TypingField.js';

export type SlideTyping = {
  edit(content: SlideContent): void;
  /** Keeps the slide as it is while an action is pending or the draft can no longer be saved. */
  disabled: boolean;
};

type Frame = { html: string; content: SlideContent; load: number };
type OpenRun = { run: TypingRun; value: string; scale: number; width: number; opening: number };

/** Everything the preview draws. The revision is left out: a change to another slide must not redraw this one mid-typing. */
const drawing = (deck: SlideDeck, index: number, content: SlideContent) =>
  JSON.stringify([deck.title, deck.theme, deck.style, index, deck.slides.length, content]);

/**
 * The selected HTML slide with its text open to typing. The frame is same-origin so the editor can reach its text,
 * and never allows scripts. It is replaced only when the slide changes from outside, so typing keeps the caret.
 * Where a browser cannot type inside such a frame, the editor lays its own input over the text instead.
 */
export function EditableHtmlSlide({ ui, useSlideFrameHook = useSlideFrame, bridge, deck, index, content, typing }: {
  bridge: DecksBridge; deck: SlideDeck; index: number; content: SlideContent; typing: SlideTyping;
} & { ui: DocumentsUi; useSlideFrameHook?: typeof useSlideFrame }) {
  const { useT } = ui;
  const t = useT();
  const { box, width } = useSlideFrameHook(false);
  const { id, revision } = deck;
  const slide = deck.slides[index]!;
  const saved = slide.content;
  const wanted = drawing(deck, index, content);
  // What the frame's text already holds, so the editor's own edits do not reload it.
  const shown = useRef('');
  const live = useRef({ wanted, content, deck, index, typing, width });
  live.current = { wanted, content, deck, index, typing, width };
  const [frame, setFrame] = useState<Frame>();
  const [error, setError] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [open, setOpen] = useState<OpenRun>();
  // Set once the frame turns out not to take typing itself.
  const [overlay, setOverlay] = useState<{ targets(): TypingTarget[] }>();
  const [places, setPlaces] = useState<TypingTarget[]>([]);

  useEffect(() => {
    if (shown.current === wanted) return;
    const parsed = slideContent.safeParse(content);
    if (!parsed.success) return;
    let active = true;
    const draft = content === saved ? undefined : parsed.data;
    const timer = window.setTimeout(() => {
      void preview(bridge, id, revision, slide.id, draft, true).then((html) => {
        if (!active) return;
        shown.current = wanted;
        setOpen(undefined);
        setError('');
        setPlaces([]);
        setFrame((previous) => ({ html, content, load: (previous?.load ?? 0) + 1 }));
      }).catch((problem: unknown) => {
        if (active) setError(slideError(problem, 'Could not render this slide.'));
      });
    }, draft ? 300 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [bridge, id, revision, slide.id, wanted, content, saved]);

  // Read after the frame is drawn at its final size, or the places would be wrong.
  useLayoutEffect(() => setPlaces(overlay?.targets() ?? []), [overlay, width]);

  // A resize moves the text under the input, so it closes instead of drifting.
  const field = open && open.width === width ? open : undefined;
  useLayoutEffect(() => field?.run.cover(), [field?.run]);

  function openRun(run: TypingRun, scale: number) {
    setOpen((previous) => ({ run, value: run.value, width: live.current.width, scale, opening: (previous?.opening ?? 0) + 1 }));
  }

  function bind(event: SyntheticEvent<HTMLIFrameElement>, loaded: Frame) {
    const doc = event.currentTarget.contentDocument;
    if (!doc) return setReadOnly(true);
    const targets = bindSlideTyping(doc, {
      content: loaded.content,
      current: () => live.current.content,
      // CSS zoom has to reach inside the frame so it keeps its own 960px layout.
      zoomed: !overlay && Math.abs(doc.documentElement.clientWidth - slideSize.width) <= 1,
      canType: () => !live.current.typing.disabled && shown.current === live.current.wanted,
      commit: (next) => {
        const { deck: held, index: at } = live.current;
        shown.current = live.current.wanted = drawing(held, at, next);
        live.current.content = next;
        live.current.typing.edit(next);
      },
      openRun: (run) => {
        const drawn = doc.querySelector('.jini-office-slide')?.getBoundingClientRect?.().width || slideSize.width;
        openRun(run, live.current.width / drawn);
      },
    });
    setOverlay(targets && { targets });
  }

  if (readOnly) return <HtmlSlideFrame ui={ui} bridge={bridge} deck={deck} index={index} draft={content === saved ? undefined : content} />;
  const label = content.title || t('Untitled slide');
  return <span ref={box} className="jini-office-slide-html is-typing" role="group" aria-label={label}>
    {frame && width > 0
      ? <iframe key={`frame:${frame.load}`} sandbox="allow-same-origin" title={label} srcDoc={frame.html} onLoad={(event) => bind(event, frame)}
        inert={Boolean(overlay)} style={{ width: slideSize.width, height: slideSize.height,
          ...(overlay ? { transform: `scale(${width / slideSize.width})` } : { zoom: width / slideSize.width }) }} />
      : <span className="jini-office-slide-html-status" role={error ? 'alert' : 'status'}>{error ? t(error) : t('Rendering slide…')}</span>}
    {frame && error && <span className="jini-office-slide-typing-error" role="alert">{t(error)}</span>}
    {places.map(({ key, rect, run }) => {
      const scale = width / slideSize.width;
      return <button key={key} type="button" className="jini-office-slide-typing-target" aria-label={`${t('Edit')} ${t('Slide text')}`}
        disabled={typing.disabled} onClick={() => openRun(run(), scale)}
        style={{ left: rect.x * scale, top: rect.y * scale, width: Math.max(24, rect.width * scale), height: Math.max(16, rect.height * scale) }} />;
    })}
    {field && <TypingField key={`field:${field.opening}`} label={t('Slide text')} value={field.value} multiline={field.run.multiline} wraps={field.run.wraps}
      style={{
        left: field.run.rect.x * field.scale, top: field.run.rect.y * field.scale,
        width: Math.max(160, field.run.rect.width * field.scale + 32),
        // At least one line of the input's own line height, or a large heading would scroll inside it.
        height: Math.max(28, field.run.rect.height * field.scale + 8, field.run.fontSize * field.scale * 1.23 + 8),
        fontSize: Math.max(12, field.run.fontSize * field.scale), ...field.run.font,
      }}
      onChange={(value) => {
        const held = field.run.type(value);
        setOpen({ ...field, value: held });
        // The words moved, so the places over them are read again.
        if (overlay) setOverlay({ ...overlay });
      }}
      onClose={() => setOpen(undefined)} />}
  </span>;
}
