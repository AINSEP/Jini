import { useLayoutEffect, useRef, useState } from 'react';
import { slideSize } from '../../slides.js';
import type { SlideBoxGestureHandlers, SlideBoxGestures } from './ports.js';
import type { BoxChangeKind, startBoxChange } from './slide-boxes.js';

type Change = ReturnType<typeof startBoxChange>;
type Session = { change: Change; scale: number };

type Options = {
  gestures: SlideBoxGestures | undefined;
  /** The width the slide is drawn at. */
  width: number;
  /** The selected box, ready to be changed, unless the slide cannot take a change now. */
  begin(): Change | undefined;
  onStart(): void;
  /** Reads the boxes again while one is being dragged. */
  measure(): void;
  /** Called once a drag is written. */
  settle(): void;
};

/** Runs the host's drag and resize gestures on the element given to `attach`. A whole drag is one change. */
export function useBoxDrag({ gestures, width, begin, onStart, measure, settle }: Options) {
  const [surface, setSurface] = useState<HTMLElement | null>(null);
  const session = useRef<Session>(undefined);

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
      onStart();
      const onScreen = surface?.parentElement?.getBoundingClientRect().width;
      session.current = { change, scale: (onScreen || width) / slideSize.width };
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

  return { attach: setSurface, reset: () => { session.current = undefined; } };
}
