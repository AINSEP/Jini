import { useLayoutEffect, useRef, useState } from 'react';
import { slideSize } from '../../slides.js';
import { arrowStep } from './box-geometry.js';
import type { SlideBoxGestureHandlers, SlideBoxGestures } from './ports.js';
import { boxAt, drawBox, findSlideBoxes, startBoxChange, type BoxChangeKind, type DrawnBox, type SlideBox } from './slide-boxes.js';
import type { SlideWriter } from './slide-writer.js';

type Page = { writer: SlideWriter; boxes: SlideBox[]; canType(): boolean };
type Session = { change: ReturnType<typeof startBoxChange>; scale: number };
export type BoxSelectionState = { box: DrawnBox; key: string };

type Options = {
  gestures: SlideBoxGestures | undefined;
  /** The width the slide is drawn at. */
  width: number;
  /** Called before and after a box changes, so that typing places and fields laid over the slide follow. */
  onChanged(): void;
};

/** Which box of the drawn slide is selected, and the drags and nudges on it. Does nothing without `gestures`. */
export function useSlideBoxes({ gestures, width, onChanged }: Options) {
  const [drawn, setDrawn] = useState<DrawnBox[]>([]);
  // Kept by position and tag, so that it survives the frame being drawn again.
  const [picked, setPicked] = useState<{ index: number; tag: string }>();
  const [surface, setSurface] = useState<HTMLElement | null>(null);
  const page = useRef<Page>(undefined);
  const session = useRef<Session>(undefined);
  const found = picked && drawn[picked.index];
  const selected = found && found.tag === picked.tag ? found : undefined;
  const latest = useRef({ selected, width, onChanged });
  latest.current = { selected, width, onChanged };

  const measure = () => setDrawn(page.current?.boxes.map(drawBox) ?? []);
  useLayoutEffect(measure, [width]);

  function pick(index: number) {
    const box = page.current?.boxes[index];
    setPicked(box && { index, tag: box.element.localName });
  }

  const pickAt = (target: EventTarget | null) => pick(page.current ? boxAt(page.current.boxes, target) : -1);

  function bind(doc: Document, writer: SlideWriter, canType: () => boolean) {
    if (!gestures) return;
    page.current = { writer, boxes: findSlideBoxes(doc, writer), canType };
    session.current = undefined;
    measure();
    doc.addEventListener('click', (event) => pickAt(event.target));
    doc.addEventListener('focusin', (event) => { if (page.current && boxAt(page.current.boxes, event.target) >= 0) pickAt(event.target); });
    doc.addEventListener('keydown', onFrameKey);
  }

  /** Keys pressed with the keyboard still in the slide, as after a click on a box without words. */
  function onFrameKey(event: KeyboardEvent) {
    if (event.key === 'Escape') setPicked(undefined);
    const step = arrowStep(event);
    // Inside words the arrows move the caret.
    if (!step || !latest.current.selected || (event.target as Element).closest?.('[contenteditable]')) return;
    event.preventDefault();
    nudge('move', ...step);
  }

  /** The selected box, ready to be changed, unless the slide cannot take a change now. */
  function begin() {
    const held = page.current;
    const box = latest.current.selected && held?.boxes[latest.current.selected.index];
    return held && box && held.canType() ? startBoxChange(held.writer, box) : undefined;
  }

  function settle() {
    measure();
    latest.current.onChanged();
  }

  function apply(kind: BoxChangeKind, dx: number, dy: number) {
    const held = session.current;
    if (!held) return;
    held.change.apply(kind, dx / held.scale, dy / held.scale);
    measure();
  }

  const handlers: SlideBoxGestureHandlers = {
    start() {
      const change = begin();
      if (!change) return;
      latest.current.onChanged();
      const onScreen = surface?.parentElement?.getBoundingClientRect().width;
      session.current = { change, scale: (onScreen || latest.current.width) / slideSize.width };
    },
    move: (dx, dy) => apply('move', dx, dy),
    resize: apply,
    end() {
      session.current?.change.commit({ place: undefined });
      session.current = undefined;
      settle();
    },
  };
  const port = useRef(handlers);
  port.current = handlers;

  useLayoutEffect(() => {
    if (!surface || !gestures) return undefined;
    const attached = gestures(surface, {
      start: () => port.current.start(),
      move: (dx, dy) => port.current.move(dx, dy),
      resize: (edge, dx, dy) => port.current.resize(edge, dx, dy),
      end: () => port.current.end(),
    });
    return () => attached.dispose();
  }, [surface, gestures]);

  /** One step from the keyboard, in slide pixels. A run of them on one box is one Undo step. */
  function nudge(kind: BoxChangeKind, dx: number, dy: number) {
    const change = begin();
    if (!change) return;
    change.apply(kind, dx, dy);
    change.commit({ place: `box:${latest.current.selected!.index}` });
    settle();
  }

  return { boxes: drawn, selected, bind, pick, pickAt, clear: () => setPicked(undefined), attach: setSurface, nudge };
}
