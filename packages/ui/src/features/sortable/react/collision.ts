/**
 * @file Which group or item a drag is over.
 *
 * A group drag only sees groups. Pointer drags must hit a target before choosing a slot.
 *
 * An item drag places the dragged row among the rows (headings and items) by its top edge: it goes
 * after every row whose center would be above that edge if the dragged row were taken out of the
 * list. Those centers do not depend on where the preview has put the row, so they are taken once,
 * when the drag starts, and never read from rows that are still being re-measured after a preview
 * change. Crossing a heading takes half the heading, and coming back to the starting point puts
 * the row back where it was. A heading is a target of its own only when its group shows no other
 * items (collapsed or empty); otherwise it means "first in that group". Crossing into another group
 * reports the item it lands next to, with `position` in the collision data.
 *
 * Keyboard drags have no pointer, so they take the nearest group or item.
 */
import {
  closestCenter, pointerWithin, type ClientRect, type Collision, type CollisionDetection, type DroppableContainer,
  type KeyboardCoordinateGetter, type UniqueIdentifier,
} from '@dnd-kit/core';
import { parseSortableHandle, type SortablePosition } from '../index.js';

const kindOf = (id: UniqueIdentifier) => parseSortableHandle({ handle: String(id) })?.kind;
const ofKind = (containers: DroppableContainer[], kind: 'group' | 'item') => containers.filter(({ id }) => kindOf(id) === kind);

type Args = Parameters<CollisionDetection>[0];
type SortableData = { containerId?: UniqueIdentifier; items?: UniqueIdentifier[] } | undefined;
/**
 * One row with the dragged one taken out. dnd-kit's rects follow scrolling, so `rect` (and `next`,
 * the rect that ends a heading) stay right while the list scrolls; `shift` is the dragged row's
 * height for rows that were below it.
 */
type Row = { id: UniqueIdentifier; kind: 'group' | 'item'; group: string; rect: ClientRect; next?: ClientRect | undefined; shift: number };

/** The `SortableContext` (`group:<id>`) and current items of a row, from its sortable data. */
const sortableOf = (data: { current?: Record<string, unknown> | null | undefined }) => data.current?.['sortable'] as SortableData;
const centerOf = ({ rect, next, shift }: Row) => (rect.top + (next?.top ?? rect.bottom)) / 2 - shift;

/** Every row's place without the dragged one, measured when the drag starts. */
function snapshotRows(args: Args): Row[] | undefined {
  const slot = args.droppableRects.get(args.active.id);
  if (!slot) return undefined;
  const items = ofKind(args.droppableContainers, 'item').flatMap((container) => {
    const rect = args.droppableRects.get(container.id);
    return rect ? [{ id: container.id, kind: 'item' as const, group: String(sortableOf(container.data)?.containerId ?? ''), rect, shift: 0 }] : [];
  });
  const headings = ofKind(args.droppableContainers, 'group').flatMap((container) => {
    const rect = args.droppableRects.get(container.id);
    const first = items.filter(({ group }) => group === String(container.id)).sort((a, b) => a.rect.top - b.rect.top)[0];
    return rect ? [{ id: container.id, kind: 'group' as const, group: String(container.id), rect, next: first?.rect, shift: 0 }] : [];
  });
  return [...headings, ...items].filter(({ id }) => id !== args.active.id)
    .map((row) => ({ ...row, shift: row.rect.top >= slot.bottom - 1 ? slot.height : 0 }))
    .sort((a, b) => centerOf(a) - centerOf(b));
}

function collision(args: Args, id: UniqueIdentifier, position: SortablePosition = 'before'): Collision[] {
  const droppableContainer = args.droppableContainers.find((container) => container.id === id);
  return [{ id, data: { droppableContainer, value: 0, position } }];
}

/** "First in this group": the group's first item now, or the group itself when it shows none. */
function firstIn(args: Args, rows: readonly Row[], row: Row, home: { id: string; list: readonly UniqueIdentifier[] }) {
  if (row.group === home.id) return collision(args, home.list[0] ?? row.id);
  return collision(args, rows.find(({ kind, group }) => kind === 'item' && group === row.group)?.id ?? row.id);
}

/** Turns "after this row" into what `useDrag` reads: an item to sort onto or cross next to, or a group. */
function targetAfter(args: Args, rows: readonly Row[], row: Row): Collision[] {
  const sortable = sortableOf(args.active.data);
  const home = { id: String(sortable?.containerId ?? ''), list: sortable?.items ?? [] };
  if (row.kind === 'group') return firstIn(args, rows, row, home);
  if (row.group !== home.id) return collision(args, row.id, 'after');
  // Within its own group, dnd-kit sorts onto the row that is in the target place now.
  const index = home.list.indexOf(row.id);
  return collision(args, index < home.list.indexOf(args.active.id) ? home.list[index + 1] ?? row.id : row.id);
}

function dropTargets(args: Args): DroppableContainer[] {
  const kind = kindOf(args.active.id);
  return args.droppableContainers.filter(({ id }) => kindOf(id) === kind || kindOf(id) === 'group');
}

/**
 * The collision detection for `<SortableGroups>`. It keeps the item-drag snapshot, so each
 * `DndContext` needs its own, and `reset()` must run when a drag starts.
 */
export function createSortableCollision() {
  let rows: Row[] | undefined;
  let latest: Args | undefined;
  const detect: CollisionDetection = (args) => {
    latest = args;
    const kind = kindOf(args.active.id);
    const targets = dropTargets(args);
    // Only keyboard drags need a nearest-target fallback because they have no pointer.
    if (!args.pointerCoordinates) {
      return closestCenter({ ...args, droppableContainers: ofKind(targets, kind === 'group' ? 'group' : 'item') });
    }

    const hits = pointerWithin({ ...args, droppableContainers: targets });
    // A pointer outside every target has no slot, even if the preview still shows a move.
    if (!hits.length || kind === 'group') return hits;

    rows ??= snapshotRows(args);
    // Before rows are measured, use the actual hit instead of guessing an insertion slot.
    if (!args.collisionRect || !rows?.length) return hits;
    const top = args.collisionRect.top;
    const row = rows.findLast((candidate) => centerOf(candidate) < top) ?? rows[0]!;
    return targetAfter(args, rows, row);
  };
  const misses = (pointerCoordinates: NonNullable<Args['pointerCoordinates']>): boolean => {
    // dnd-kit can end a drag without a move event for the release coordinates.
    return Boolean(latest && !pointerWithin({ ...latest, pointerCoordinates, droppableContainers: dropTargets(latest) }).length);
  };
  return { detect, misses, reset: () => { rows = undefined; latest = undefined; } };
}

/** The `position` an item collision carries: `after` when the item lands below the one it names. */
export function collisionPosition(collisions: readonly Collision[] | null): SortablePosition {
  return collisions?.[0]?.data?.['position'] === 'after' ? 'after' : 'before';
}

const directions: Record<string, 1 | -1> = { ArrowDown: 1, ArrowUp: -1 };

/**
 * Arrow keys move a keyboard drag to the center of the next group (group drags) or item (item
 * drags) above or below, including the original slot when the user reverses direction.
 */
export const sortableKeyboardCoordinates: KeyboardCoordinateGetter = (event, { context }) => {
  const direction = directions[event.code];
  const { active, collisionRect, droppableContainers } = context;
  if (!direction || !active || !collisionRect) return undefined;
  event.preventDefault();
  const kind = kindOf(active.id) ?? 'item';
  const center = collisionRect.top + collisionRect.height / 2;
  const next = ofKind(droppableContainers.getEnabled(), kind)
    .flatMap(({ rect }) => (rect.current ? [rect.current] : []))
    .filter((rect) => (rect.top + rect.height / 2 - center) * direction > 1)
    .sort((a, b) => (a.top - b.top) * direction)[0];
  if (!next) return undefined;
  return { x: next.left, y: next.top + next.height / 2 - collisionRect.height / 2 };
};
