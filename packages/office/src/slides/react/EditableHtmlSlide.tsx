import type { DocumentsUi, SlideBoxGestures } from './ports.js';
import { BoxSelection, BoxTargets } from './BoxViews.js';
import { smallestWhereItIs } from './box-geometry.js';
import type { DrawnBox } from './slide-boxes.js';
import { useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';
import { slideContent, slideSize, type DecksBridge, type SlideContent, type SlideDeck } from '../../slides.js';
import { HtmlSlideFrame, preview, useSlideFrame, type PreviewMarks } from './HtmlSlide.js';
import { slideError } from './live-decks.js';
import { bindSlideTyping, type TypingRun, type TypingTarget } from './slide-typing.js';
import { createSlideWriter, type SlideStep } from './slide-writer.js';
import { useSlideBoxes } from './useSlideBoxes.js';
import { OpenTypingField, TypingFrame, TypingPlaces, type Frame, type OpenRun } from './TypingViews.js';

export type SlideTyping = {
  edit(content: SlideContent, step?: SlideStep): void;
  /** Keeps the slide as it is while an action is pending or the draft can no longer be saved. */
  disabled: boolean;
  /** Opt-in: moving and resizing the slide's absolutely positioned boxes. */
  boxes?: SlideBoxGestures;
};


/** Everything the preview draws. The revision is left out: a change to another slide must not redraw this one mid-typing. */
const drawing = (deck: SlideDeck, index: number, content: SlideContent) =>
  JSON.stringify([deck.title, deck.theme, deck.style, index, deck.slides.length, content]);

/** Draws after `delay` and reports the outcome, unless cancelled first by the returned function. */
function drawAfter(delay: number, draw: () => Promise<string>, { show, fail }: { show(html: string): void; fail(problem: unknown): void }) {
  let active = true;
  const timer = window.setTimeout(() => {
    void draw().then((html) => {
      if (active) show(html);
    }).catch((problem: unknown) => {
      if (active) fail(problem);
    });
  }, delay);
  return () => { active = false; window.clearTimeout(timer); };
}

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
  const boxes = useSlideBoxes({ gestures: typing.boxes, width, onChanged: () => {
    setOpen(undefined);
    // The words may have moved, so the places over them are read again.
    setOverlay((previous) => previous && { ...previous });
  } });

  useEffect(() => {
    if (shown.current === wanted) return undefined;
    const parsed = slideContent.safeParse(content);
    if (!parsed.success) return undefined;
    const draft = content === saved ? undefined : parsed.data;
    const show = (html: string) => {
      shown.current = wanted;
      setOpen(undefined);
      setError('');
      setPlaces([]);
      setFrame((previous) => ({ html, content, load: (previous?.load ?? 0) + 1 }));
    };
    const fail = (problem: unknown) => setError(slideError(problem, 'Could not render this slide.'));
    const marks: PreviewMarks = { editable: true, ...(live.current.typing.boxes && { boxes: true }) };
    return drawAfter(draft ? 300 : 0, () => preview(bridge, id, revision, slide.id, draft, marks), { show, fail });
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
    if (!doc) {
      setReadOnly(true);
      return;
    }
    const host = {
      content: loaded.content,
      current: () => live.current.content,
      canType: () => !live.current.typing.disabled && shown.current === live.current.wanted,
      commit: (next: SlideContent, step?: SlideStep) => {
        const { deck: held, index: at } = live.current;
        shown.current = live.current.wanted = drawing(held, at, next);
        live.current.content = next;
        live.current.typing.edit(next, step);
      },
    };
    // Typing and boxes write through one writer, so that neither's change leaves the other's offsets behind.
    const writer = createSlideWriter(host);
    const targets = bindSlideTyping(doc, {
      ...host, writer,
      // CSS zoom has to reach inside the frame so it keeps its own 960px layout.
      zoomed: !overlay && Math.abs(doc.documentElement.clientWidth - slideSize.width) <= 1,
      openRun: (run) => {
        const drawn = doc.querySelector('.jini-office-slide')?.getBoundingClientRect?.().width || slideSize.width;
        openRun(run, live.current.width / drawn);
      },
    });
    boxes.bind(doc, writer, host.canType);
    setOverlay(targets && { targets });
  }

  function typeInField(open: OpenRun, value: string) {
    const held = open.run.type(value);
    setOpen({ ...open, value: held });
    // The words moved, so the places over them are read again.
    if (overlay) setOverlay({ ...overlay });
  }

  if (readOnly) return <HtmlSlideFrame ui={ui} bridge={bridge} deck={deck} index={index} draft={content === saved ? undefined : content} />;
  const label = content.title || t('Untitled slide');
  const scale = width / slideSize.width;
  // Where the frame takes no pointer, a shape under a paragraph's padding would be out of its reach: it goes on top.
  const raised = (held: DrawnBox) => Boolean(overlay) && held.bare && smallestWhereItIs(held.rect, places.map(({ rect }) => rect));
  const targets = (onTop: boolean) => <BoxTargets t={t} boxes={boxes.boxes.filter((held) => raised(held) === onTop)} selected={boxes.selected?.index}
    scale={scale} overlaid={Boolean(overlay)} onPick={boxes.pick} onNudge={boxes.nudge} onClear={boxes.clear} />;
  return <span ref={box} className="jini-office-slide-html is-typing" role="group" aria-label={label}
    onClick={(event) => { if (event.target === event.currentTarget) boxes.clear(); }}>
    <TypingFrame t={t} frame={frame} width={width} label={label} overlaid={Boolean(overlay)} error={error} onLoad={bind} />
    {frame && error && <span className="jini-office-slide-typing-error" role="alert">{t(error)}</span>}
    {targets(false)}
    <TypingPlaces t={t} places={places} scale={scale} disabled={typing.disabled} onOpen={openRun} onPick={boxes.pickAt} />
    {targets(true)}
    {boxes.selected && <BoxSelection key={`${boxes.selected.index}:${boxes.selected.bare}`} t={t} box={boxes.selected} scale={scale}
      disabled={typing.disabled} attach={boxes.attach} onNudge={boxes.nudge} onClear={boxes.clear} />}
    <OpenTypingField t={t} field={field} onType={typeInField} onClose={() => setOpen(undefined)} />
  </span>;
}
