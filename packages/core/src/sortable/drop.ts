/**
 * @file What a drag shows and what a drop commits, as plain functions over a merged order. Any drag
 * mechanism (pointer, touch, keyboard, or a future native adapter) reports which group or item the
 * dragged one is over; these turn that into a preview order and, at the drop, one command.
 */
import type { SortableCommand, SortablePosition, SortableTarget } from './commands.js';
import type { SortableGroupOrder } from './order.js';

type Groups = readonly SortableGroupOrder[];
const homeOf = (groups: Groups, item: string) => groups.find(({ items }) => items.includes(item));

function arrayMove(list: readonly string[], from: number, to: number) {
  const next = [...list];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

/**
 * While dragging an item over another group, shows it in that group: before the item it is over
 * (after it when `position` is `after`), or first when it is over the group itself. Closed groups
 * are skipped, since their items are not on screen; dropping on one is handled by `dropCommand`.
 * Returns `groups` itself when nothing moves.
 * @complexity O(n) in the ids.
 */
export function previewItemMove(
  { groups, item, over }: { groups: Groups; item: string; over: SortableTarget },
  { closed = [], position = 'before' }: { closed?: readonly string[]; position?: SortablePosition } = {},
): Groups {
  const from = homeOf(groups, item);
  const to = over.kind === 'group' ? groups.find(({ id }) => id === over.id) : homeOf(groups, over.id);
  if (!from || !to || from.id === to.id || closed.includes(to.id)) return groups;
  const index = over.kind === 'item' ? Math.max(0, to.items.indexOf(over.id) + Number(position === 'after')) : 0;
  return groups.map(({ id, items }) => {
    if (id === from.id) return { id, items: items.filter((entry) => entry !== item) };
    if (id !== to.id) return { id, items };
    return { id, items: [...items.slice(0, index), item, ...items.slice(index)] };
  });
}

function groupDrop(original: Groups, active: SortableTarget, over: SortableTarget): SortableCommand | undefined {
  if (over.kind !== 'group' || over.id === active.id) return;
  const ids = original.map(({ id }) => id);
  const position = ids.indexOf(over.id) > ids.indexOf(active.id) ? 'after' : 'before';
  return { type: 'move-group', group: active.id, anchor: over.id, position };
}

/** The item's final list in its (possibly new) group, after sorting within that group. */
function finalItems(groups: Groups, item: string, over: SortableTarget) {
  const home = homeOf(groups, item);
  if (!home) return;
  const target = over.kind === 'item' && over.id !== item ? home.items.indexOf(over.id) : -1;
  return { group: home.id, items: target < 0 ? home.items : arrayMove(home.items, home.items.indexOf(item), target) };
}

function itemCommand(item: string, group: string, items: readonly string[]): SortableCommand {
  const index = items.indexOf(item);
  const next = items[index + 1];
  const previous = items[index - 1];
  if (next !== undefined) return { type: 'move-item', item, group, anchor: next, position: 'before' };
  return previous !== undefined ? { type: 'move-item', item, group, anchor: previous, position: 'after' } : { type: 'move-item', item, group };
}

function unchanged(original: Groups, group: string, items: readonly string[]) {
  const before = original.find(({ id }) => id === group)?.items;
  return before !== undefined && before.length === items.length && before.every((id, index) => items[index] === id);
}

function closedGroupDrop(original: Groups, groups: Groups, item: string, over: SortableTarget, closed: readonly string[]): SortableCommand | undefined {
  if (over.kind !== 'group' || !closed.includes(over.id) || homeOf(groups, item)?.id === over.id) return;
  const first = original.find(({ id }) => id === over.id)?.items[0];
  return { type: 'move-item', item, group: over.id, anchor: first, position: 'before' };
}

/**
 * The command for a drop, or nothing when the order would not change. `original` is the order when
 * the drag began, `groups` the preview shown while dragging. An item dropped on a closed group goes
 * to the top of that group.
 * @complexity O(n) in the ids.
 */
export function dropCommand(
  { original, groups, active, over }: { original: Groups; groups: Groups; active: SortableTarget; over: SortableTarget | undefined },
  { closed = [] }: { closed?: readonly string[] } = {},
): SortableCommand | undefined {
  if (!over) return;
  if (active.kind === 'group') return groupDrop(original, active, over);
  const closedDrop = closedGroupDrop(original, groups, active.id, over, closed);
  if (closedDrop) return closedDrop;
  const result = finalItems(groups, active.id, over);
  if (!result || unchanged(original, result.group, result.items)) return;
  return itemCommand(active.id, result.group, result.items);
}
