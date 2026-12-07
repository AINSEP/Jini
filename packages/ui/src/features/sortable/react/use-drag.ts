/**
 * @file One drag, start to drop: the preview order while an item crosses groups, the closed group
 * it would drop into, and the one command the drop commits.
 */
import type { DragEndEvent, DragOverEvent, DragStartEvent, UniqueIdentifier } from '@dnd-kit/core';
import { useRef, useState } from 'react';
import { collisionPosition } from './collision.js';
import { dropCommand, parseSortableHandle, previewItemMove, type SortableCommand, type SortableGroupOrder, type SortableTarget } from '../index.js';

type Groups = readonly SortableGroupOrder[];
const targetOf = (id: UniqueIdentifier | undefined) => (id === undefined ? undefined : parseSortableHandle({ handle: String(id) }));

/**
 * dnd-kit only stops the click that follows a drag from propagating, so a link under the drop
 * would still navigate. This cancels that one click: right after a pointer drop, or until the key
 * that dropped a keyboard drag is released.
 */
function cancelNextClick(activator: Event | null) {
  const cancel = (event: MouseEvent) => { event.preventDefault(); event.stopPropagation(); };
  const stop = () => window.removeEventListener('click', cancel, { capture: true });
  window.addEventListener('click', cancel, { capture: true, once: true });
  if (activator?.type !== 'keydown') { setTimeout(stop, 0); return; }
  window.addEventListener('keyup', () => setTimeout(stop, 0), { capture: true, once: true });
  setTimeout(stop, 1000);
}

function dropInto(active: SortableTarget | undefined, over: SortableTarget | undefined, closed: readonly string[]) {
  return active?.kind === 'item' && over?.kind === 'group' && closed.includes(over.id) ? over.id : undefined;
}

/** Native link and image drags would take over from dnd-kit, so rows never start one. */
export const preventNativeDrag = (event: { preventDefault: () => void }): void => event.preventDefault();

export function useDrag({ merged, closed, onDrop }: {
  merged: Groups; closed: readonly string[]; onDrop: (command: SortableCommand, target: SortableTarget, original: Groups) => void;
}): { groups: Groups; active: SortableTarget | undefined; dropInto: string | undefined; handlers: {
  onDragStart: (event: DragStartEvent) => void; onDragOver: (event: DragOverEvent) => void;
  onDragEnd: (event: DragEndEvent) => void; onDragCancel: () => void;
} } {
  const [preview, setPreview] = useState<Groups>();
  const [active, setActive] = useState<SortableTarget>();
  const [over, setOver] = useState<string>();
  const original = useRef<Groups>(merged);
  const shown = useRef<Groups | undefined>(undefined);
  const show = (next: Groups | undefined) => { shown.current = next; setPreview(next); };
  const finish = () => { show(undefined); setActive(undefined); setOver(undefined); };
  const onDragStart = ({ active: started }: DragStartEvent) => {
    original.current = merged;
    shown.current = undefined;
    setActive(targetOf(started.id));
  };
  const onDragOver = ({ active: dragged, over: target, collisions }: DragOverEvent) => {
    const item = targetOf(dragged.id);
    const place = targetOf(target?.id);
    setOver(dropInto(item, place, closed));
    if (item?.kind !== 'item' || !place) return;
    const base = shown.current ?? original.current;
    const next = previewItemMove({ groups: base, item: item.id, over: place }, { closed, position: collisionPosition(collisions) });
    if (next !== base) show(next);
  };
  const onDragEnd = ({ active: dragged, over: target, activatorEvent }: DragEndEvent) => {
    const item = targetOf(dragged.id);
    const groups = shown.current ?? original.current;
    finish();
    cancelNextClick(activatorEvent);
    const command = item && dropCommand({ original: original.current, groups, active: item, over: targetOf(target?.id) }, { closed });
    if (item && command) onDrop(command, item, original.current);
  };
  return { groups: preview ?? merged, active, dropInto: over, handlers: { onDragStart, onDragOver, onDragEnd, onDragCancel: finish } };
}
