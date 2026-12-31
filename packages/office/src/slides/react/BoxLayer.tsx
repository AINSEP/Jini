import type { ReactNode } from 'react';
import { BoxSelection, BoxTargets } from './BoxViews.js';
import { smallestWhereItIs } from './box-geometry.js';
import type { TypingTarget } from './slide-typing.js';
import type { Translate } from './ports.js';
import type { DrawnBox } from './slide-boxes.js';
import type { useSlideBoxes } from './useSlideBoxes.js';

/** The boxes laid over the slide. The places to type, given as children, sit between the lower and the raised ones. */
export function BoxLayer({ t, boxes, places, overlaid, scale, disabled, children }: {
  t: Translate;
  boxes: ReturnType<typeof useSlideBoxes>;
  places: TypingTarget[];
  overlaid: boolean;
  scale: number;
  disabled: boolean;
  children: ReactNode;
}) {
  // Where the frame takes no pointer, a shape under a paragraph's padding would be out of its reach: it goes on top.
  const raised = (held: DrawnBox) => overlaid && held.bare && smallestWhereItIs(held.rect, places.map(({ rect }) => rect));
  const targets = (onTop: boolean) => <BoxTargets t={t} boxes={boxes.boxes.filter((held) => raised(held) === onTop)} selected={boxes.selected?.index}
    scale={scale} overlaid={overlaid} onPick={boxes.pick} onNudge={boxes.nudge} onClear={boxes.clear} />;
  return <>
    {targets(false)}
    {children}
    {targets(true)}
    {boxes.selected && <BoxSelection key={`${boxes.selected.index}:${boxes.selected.bare}`} t={t} box={boxes.selected} scale={scale}
      disabled={disabled} attach={boxes.attach} onNudge={boxes.nudge} onClear={boxes.clear} />}
  </>;
}
