/** The selection box and handles, drawn in the editor's page over the slide. */
import type { KeyboardEvent, PointerEvent } from 'react';
import type { DocumentsUi, SlideBoxEdge } from './ports.js';
import type { BoxChangeKind, DrawnBox } from './slide-boxes.js';

type Translate = ReturnType<DocumentsUi['useT']>;

const place = ({ rect }: DrawnBox, scale: number) =>
  ({ left: rect.x * scale, top: rect.y * scale, width: rect.width * scale, height: rect.height * scale });

/** One button per box: the keyboard's way to select it, and the pointer's too where the frame takes none. */
export function BoxTargets({ t, boxes, scale, overlaid, onPick, onClear }: {
  t: Translate; boxes: DrawnBox[]; scale: number; overlaid: boolean; onPick(index: number): void; onClear(): void;
}) {
  return boxes.map((box) => <button key={box.index} type="button" aria-label={`${t('Select box')}: ${box.name}`}
    className={`jini-office-slide-box-target${overlaid ? ' is-overlaid' : ''}`} style={place(box, scale)}
    onClick={() => onPick(box.index)} onKeyDown={(event) => { if (event.key === 'Escape') dismiss(event, onClear); }} />);
}

const handles: [SlideBoxEdge, string][] = [
  ['nw', 'Resize box from the top left'], ['n', 'Resize box from the top'], ['ne', 'Resize box from the top right'],
  ['e', 'Resize box from the right'], ['se', 'Resize box from the bottom right'], ['s', 'Resize box from the bottom'],
  ['sw', 'Resize box from the bottom left'], ['w', 'Resize box from the left'],
];

const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Escape here drops the selection only, and must not also leave full screen. */
function dismiss(event: KeyboardEvent, clear: () => void) {
  event.preventDefault();
  event.stopPropagation();
  clear();
}

/** The frame would swallow a pointer that crosses it, so it takes none while a handle is held. */
function holdFrame(event: PointerEvent<HTMLElement>) {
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

export function BoxSelection({ t, box, scale, disabled, attach, onNudge, onClear }: {
  t: Translate; box: DrawnBox; scale: number; disabled: boolean; attach(element: HTMLElement | null): void;
  onNudge(kind: BoxChangeKind, dx: number, dy: number): void; onClear(): void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') dismiss(event, onClear);
    const arrow = arrows[event.key];
    if (!arrow) return;
    event.preventDefault();
    event.stopPropagation();
    const size = event.shiftKey ? 10 : 1;
    const edge = (event.target as HTMLElement).dataset.jiniResize as SlideBoxEdge | undefined;
    onNudge(edge ?? 'move', arrow[0] * size, arrow[1] * size);
  }
  const placed = place(box, scale);
  return <span ref={attach} className="jini-office-slide-box" style={placed} onKeyDown={onKeyDown} onPointerDown={holdFrame}>
    {box.bare && <span className="jini-office-slide-box-surface" data-jini-move="" aria-hidden="true" />}
    {['n', 'e', 's', 'w'].map((side) => <span key={side} className={`jini-office-slide-box-side is-${side}`} data-jini-move="" aria-hidden="true" />)}
    <button type="button" className={`jini-office-slide-box-grip${placed.top < 24 ? ' is-inside' : ''}`} data-jini-move=""
      aria-label={`${t('Move box')}: ${box.name}`} disabled={disabled}><span aria-hidden="true">✥</span></button>
    {handles.map(([edge, label]) => <button key={edge} type="button" className={`jini-office-slide-box-handle is-${edge}`}
      data-jini-resize={edge} aria-label={t(label)} disabled={disabled} />)}
  </span>;
}
