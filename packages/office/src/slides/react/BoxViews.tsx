/** The selection box and handles, drawn in the editor's page over the slide. */
import type { KeyboardEvent, PointerEvent } from 'react';
import { slideSize } from '../../slides.js';
import { arrowStep } from './box-geometry.js';
import type { DocumentsUi, SlideBoxEdge } from './ports.js';
import type { BoxChangeKind, DrawnBox } from './slide-boxes.js';

type Translate = ReturnType<DocumentsUi['useT']>;

const place = ({ rect }: DrawnBox, scale: number) =>
  ({ left: rect.x * scale, top: rect.y * scale, width: rect.width * scale, height: rect.height * scale });

type Nudge = (kind: BoxChangeKind, dx: number, dy: number) => void;

/** Escape drops the selection and arrows change it. Neither may also leave full screen or turn the slide. */
function boxKey(event: KeyboardEvent, onClear: () => void, kind: BoxChangeKind, onNudge: Nudge | undefined) {
  const step = onNudge && arrowStep(event);
  if (!step && event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  if (step) onNudge(kind, ...step);
  else onClear();
}

/** One button per box: the keyboard's way to select it, and the pointer's too where the frame takes none. */
export function BoxTargets({ t, boxes, selected, scale, overlaid, onPick, onNudge, onClear }: {
  t: Translate; boxes: DrawnBox[]; selected: number | undefined; scale: number; overlaid: boolean;
  onPick(index: number): void; onNudge: Nudge; onClear(): void;
}) {
  return boxes.map((box) => <button key={box.index} type="button" aria-label={`${t('Select box')}: ${box.name}`}
    className={`jini-office-slide-box-target${overlaid ? ' is-overlaid' : ''}`} style={place(box, scale)}
    onClick={() => onPick(box.index)}
    onKeyDown={(event) => boxKey(event, onClear, 'move', box.index === selected ? onNudge : undefined)} />);
}

const handles: [SlideBoxEdge, string][] = [
  ['nw', 'Resize box from the top left'], ['n', 'Resize box from the top'], ['ne', 'Resize box from the top right'],
  ['e', 'Resize box from the right'], ['se', 'Resize box from the bottom right'], ['s', 'Resize box from the bottom'],
  ['sw', 'Resize box from the bottom left'], ['w', 'Resize box from the left'],
];

/**
 * Readies the page for a drag. The frame would swallow a pointer that crosses it, so it takes none while
 * a handle is held. The keyboard goes to the move handle, not the editor around it, so that arrows nudge.
 */
function hold(event: PointerEvent<HTMLElement>) {
  event.preventDefault();
  event.currentTarget.querySelector<HTMLElement>('.jini-office-slide-box-grip')?.focus({ preventScroll: true });
  const layer = event.currentTarget.parentElement;
  const view = layer?.ownerDocument.defaultView;
  if (!layer || !view) return;
  const release = () => {
    layer.removeAttribute('data-jini-dragging');
    view.removeEventListener('pointerup', release);
    view.removeEventListener('pointercancel', release);
  };
  layer.setAttribute('data-jini-dragging', '');
  view.addEventListener('pointerup', release);
  view.addEventListener('pointercancel', release);
}

/** The move handle sits above the box; with no room there, below it; on a box as tall as the slide, inside. */
function gripSide({ top, height }: { top: number; height: number }, scale: number) {
  const room = 30;
  if (top >= room) return '';
  return top + height + room <= slideSize.height * scale ? ' is-below' : ' is-inside';
}

export function BoxSelection({ t, box, scale, disabled, attach, onNudge, onClear }: {
  t: Translate; box: DrawnBox; scale: number; disabled: boolean; attach(element: HTMLElement | null): void;
  onNudge: Nudge; onClear(): void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const edge = (event.target as HTMLElement).dataset.jiniResize as SlideBoxEdge | undefined;
    boxKey(event, onClear, edge ?? 'move', onNudge);
  }
  const placed = place(box, scale);
  return <span ref={attach} className="jini-office-slide-box" style={placed} onKeyDown={onKeyDown} onPointerDown={hold}>
    {box.bare && <span className="jini-office-slide-box-surface" data-jini-move="" aria-hidden="true" />}
    {['n', 'e', 's', 'w'].map((side) => <span key={side} className={`jini-office-slide-box-side is-${side}`} data-jini-move="" aria-hidden="true" />)}
    <button type="button" className={`jini-office-slide-box-grip${gripSide(placed, scale)}`} data-jini-move=""
      aria-label={`${t('Move box')}: ${box.name}`} disabled={disabled}><span aria-hidden="true">✥</span></button>
    {handles.map(([edge, label]) => <button key={edge} type="button" className={`jini-office-slide-box-handle is-${edge}`}
      data-jini-resize={edge} aria-label={t(label)} disabled={disabled} />)}
  </span>;
}
