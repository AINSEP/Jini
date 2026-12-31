import { useLayoutEffect, useRef, useState } from 'react';
import type { TypingRun, TypingTarget } from './slide-typing.js';
import type { OpenRun } from './TypingViews.js';

/** What the editor lays over the slide for typing: the open input, and the places to open one from. */
export function useTypingLayer(width: number) {
  const latest = useRef(width);
  latest.current = width;
  const [open, setOpen] = useState<OpenRun>();
  // Set once the frame turns out not to take typing itself.
  const [overlay, setOverlay] = useState<{ targets(): TypingTarget[] }>();
  const [places, setPlaces] = useState<TypingTarget[]>([]);

  // Read after the frame is drawn at its final size, or the places would be wrong.
  useLayoutEffect(() => setPlaces(overlay?.targets() ?? []), [overlay, width]);

  // A resize moves the text under the input, so it closes instead of drifting.
  const field = open && open.width === width ? open : undefined;
  useLayoutEffect(() => field?.run.cover(), [field?.run]);

  const close = () => setOpen(undefined);
  const reread = () => setOverlay((previous) => previous && { ...previous });

  return {
    overlaid: Boolean(overlay),
    places,
    field,
    close,
    /** Takes `targets` from a frame that cannot take typing itself. */
    attach: (targets: (() => TypingTarget[]) | undefined) => setOverlay(targets && { targets }),
    reset() {
      close();
      setPlaces([]);
    },
    boxesChanged() {
      close();
      // The words may have moved, so the places over them are read again.
      reread();
    },
    openRun(run: TypingRun, scale: number) {
      setOpen((previous) => ({ run, value: run.value, width: latest.current, scale, opening: (previous?.opening ?? 0) + 1 }));
    },
    type(open: OpenRun, value: string) {
      const held = open.run.type(value);
      setOpen({ ...open, value: held });
      // The words moved, so the places over them are read again.
      reread();
    },
  };
}
