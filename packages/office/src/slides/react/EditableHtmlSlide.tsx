import type { DocumentsUi } from './ports.js';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { slideContent, slideSize, type DecksBridge, type SlideContent, type SlideDeck } from '../../slides.js';
import { HtmlSlideFrame, preview, useSlideFrame } from './HtmlSlide.js';
import { slideError } from './live-decks.js';
import { bindSlideTyping, type TypingRun } from './slide-typing.js';
import { TypingField } from './TypingField.js';

export type SlideTyping = {
  edit(content: SlideContent): void;
  /** Keeps the slide as it is while an action is pending or the draft can no longer be saved. */
  disabled: boolean;
};

type Frame = { html: string; content: SlideContent; revision: number; load: number };
type OpenRun = { run: TypingRun; value: string; scale: number; width: number; opening: number };

/**
 * The selected HTML slide with its text open to typing. The frame is same-origin so the editor can reach its text,
 * and never allows scripts. It is replaced only when the content changes from outside, so typing keeps the caret.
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
  const wanted = `${revision}:${JSON.stringify(content)}`;
  // What the frame's text already holds, so the editor's own edits do not reload it.
  const shown = useRef('');
  const live = useRef({ wanted, typing, width });
  live.current = { wanted, typing, width };
  const [frame, setFrame] = useState<Frame>();
  const [error, setError] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [open, setOpen] = useState<OpenRun>();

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
        setFrame((previous) => ({ html, content, revision, load: (previous?.load ?? 0) + 1 }));
      }).catch((problem: unknown) => {
        if (active) setError(slideError(problem, 'Could not render this slide.'));
      });
    }, draft ? 300 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [bridge, id, revision, slide.id, wanted, content, saved]);

  function bind(event: SyntheticEvent<HTMLIFrameElement>, loaded: Frame) {
    const doc = event.currentTarget.contentDocument;
    // CSS zoom has to reach inside the frame so it keeps its own 960px layout. Where it does not, or where a
    // scriptless frame reports no events, typing could not be saved, so the slide stays read-only.
    const bound = doc !== null && Math.abs(doc.documentElement.clientWidth - slideSize.width) <= 1 && bindSlideTyping(doc, {
      content: loaded.content,
      canType: () => !live.current.typing.disabled && shown.current === live.current.wanted,
      commit: (next) => {
        shown.current = live.current.wanted = `${loaded.revision}:${JSON.stringify(next)}`;
        live.current.typing.edit(next);
      },
      openRun: (run) => {
        const drawn = doc.querySelector('.jini-office-slide')?.getBoundingClientRect?.().width || slideSize.width;
        setOpen((previous) => ({ run, value: run.value, width: live.current.width, scale: live.current.width / drawn,
          opening: (previous?.opening ?? 0) + 1 }));
      },
    });
    if (!bound) setReadOnly(true);
  }

  if (readOnly) return <HtmlSlideFrame ui={ui} bridge={bridge} deck={deck} index={index} draft={content === saved ? undefined : content} />;
  const label = content.title || t('Untitled slide');
  // A resize moves the text under the input, so it closes instead of drifting.
  const field = open && open.width === width ? open : undefined;
  return <span ref={box} className="jini-office-slide-html is-typing" role="group" aria-label={label}>
    {frame && width > 0
      ? <iframe key={`frame:${frame.load}`} sandbox="allow-same-origin" title={label} srcDoc={frame.html} onLoad={(event) => bind(event, frame)}
        style={{ width: slideSize.width, height: slideSize.height, zoom: width / slideSize.width }} />
      : <span className="jini-office-slide-html-status" role={error ? 'alert' : 'status'}>{error ? t(error) : t('Rendering slide…')}</span>}
    {frame && error && <span className="jini-office-slide-typing-error" role="alert">{t(error)}</span>}
    {field && <TypingField key={`field:${field.opening}`} label={t('Slide text')} value={field.value} multiline={field.run.multiline}
      style={{
        left: field.run.rect.x * field.scale, top: field.run.rect.y * field.scale,
        width: Math.max(160, field.run.rect.width * field.scale + 32), height: Math.max(28, field.run.rect.height * field.scale + 8),
        fontSize: Math.max(12, field.run.fontSize * field.scale),
      }}
      onChange={(value) => {
        const held = field.run.type(value);
        setOpen({ ...field, value: held });
      }}
      onClose={() => setOpen(undefined)} />}
  </span>;
}
