import { useEffect, useRef, useState } from 'react';
import { slideContent, type DecksBridge, type SlideContent, type SlideDeck } from '../../slides.js';
import type { SlideBoxGestures } from './ports.js';
import { preview, type PreviewMarks } from './HtmlSlide.js';
import { slideError } from './live-decks.js';
import type { SlideStep } from './slide-writer.js';
import type { Frame } from './TypingViews.js';

export type SlideTyping = {
  edit(content: SlideContent, step?: SlideStep): void;
  /** Keeps the slide as it is while an action is pending or the draft can no longer be saved. */
  disabled: boolean;
  /** Opt-in: moving and resizing the slide's absolutely positioned boxes. */
  boxes?: SlideBoxGestures;
};

/** Everything the preview draws. The revision is left out: a change to another slide must not redraw this one mid-typing. */
export const drawing = (deck: SlideDeck, index: number, content: SlideContent) =>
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

type Options = {
  bridge: DecksBridge; deck: SlideDeck; index: number; content: SlideContent; typing: SlideTyping;
  /** The width the slide is drawn at. */
  width: number;
  /** Called as a new frame replaces the old one, so that nothing laid over the old one stays. */
  onDrawn(): void;
};

/** The frame to show for the slide, redrawn when the slide changes from outside the frame. */
export function useDrawnSlide({ bridge, deck, index, content, typing, width, onDrawn }: Options) {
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

  useEffect(() => {
    if (shown.current === wanted) return undefined;
    const parsed = slideContent.safeParse(content);
    if (!parsed.success) return undefined;
    const draft = content === saved ? undefined : parsed.data;
    const show = (html: string) => {
      shown.current = wanted;
      onDrawn();
      setError('');
      setFrame((previous) => ({ html, content, load: (previous?.load ?? 0) + 1 }));
    };
    const fail = (problem: unknown) => setError(slideError(problem, 'Could not render this slide.'));
    const marks: PreviewMarks = { editable: true, ...(live.current.typing.boxes && { boxes: true }) };
    return drawAfter(draft ? 300 : 0, () => preview(bridge, id, revision, slide.id, draft, marks), { show, fail });
  }, [bridge, id, revision, slide.id, wanted, content, saved]);

  return { frame, error, shown, live };
}

export type DrawnSlide = ReturnType<typeof useDrawnSlide>;
