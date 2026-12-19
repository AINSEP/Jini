/**
 * @file Moves as plain commands, so a pointer drop, a keyboard shortcut, a context menu and an AI
 * agent all change the order the same way. Every group and item also has a stable string handle an
 * agent can name.
 */
import { emptySortableOrder, mergeSortableOrder, toSortableOrder, type SortableGroupOrder, type SortableLayout, type SortableOrder } from './order.js';

export type SortablePosition = 'before' | 'after';
export type SortableTarget = { readonly kind: 'group' | 'item'; readonly id: string };

export type SortableCommand =
  /** Put a group before or after another group. */
  | { readonly type: 'move-group'; readonly group: string; readonly anchor: string; readonly position: SortablePosition }
  /** Put an item before or after another item of `group`, or at the end of `group` without an anchor. */
  | { readonly type: 'move-item'; readonly item: string; readonly group: string; readonly anchor?: string | undefined; readonly position?: SortablePosition | undefined }
  /** Go back to the default order. */
  | { readonly type: 'reset' };

/** A command that names a group or item that does not exist now. */
export class SortableCommandError extends Error {
  override readonly name = 'SortableCommandError';
}

/** The agent handle of a group or item, e.g. `group:work` or `item:inbox`. */
export function sortableHandle({ kind, id }: SortableTarget, _optional: Record<string, never> = {}): string {
  return `${kind}:${id}`;
}

export function parseSortableHandle({ handle }: { handle: string }, _optional: Record<string, never> = {}): SortableTarget | undefined {
  const match = /^(group|item):(.+)$/su.exec(handle);
  return match?.[1] && match[2] ? { kind: match[1] as SortableTarget['kind'], id: match[2] } : undefined;
}

function insertNear(list: readonly string[], id: string, anchor: string | undefined, position: SortablePosition): string[] {
  if (id === anchor) return [...list];
  const remaining = list.filter((entry) => entry !== id);
  const index = anchor === undefined ? remaining.length : remaining.indexOf(anchor) + Number(position === 'after');
  remaining.splice(index, 0, id);
  return remaining;
}

/** Throws unless every group and item the command names is shown now. */
function checkCommand(shown: readonly SortableGroupOrder[], command: Exclude<SortableCommand, { type: 'reset' }>) {
  if (command.type === 'move-group') {
    if (!shown.some(({ id }) => id === command.group) || !shown.some(({ id }) => id === command.anchor)) throw new SortableCommandError('That group is not available.');
    return;
  }
  const target = shown.find(({ id }) => id === command.group);
  if (!target || !shown.some(({ items }) => items.includes(command.item))) throw new SortableCommandError('That item or group is not available.');
  if (command.anchor !== undefined && !target.items.includes(command.anchor)) throw new SortableCommandError('That item is not in the target group.');
}

/** Hidden groups between shown ones stay where they are: the group moves next to its anchor. */
function moveGroup(groups: readonly SortableGroupOrder[], { group, anchor, position }: Extract<SortableCommand, { type: 'move-group' }>) {
  const byId = new Map(groups.map((entry) => [entry.id, entry]));
  return insertNear(groups.map(({ id }) => id), group, anchor, position).flatMap((id) => byId.get(id) ?? []);
}

/** Hidden items stay where they are: the item moves next to its (shown) anchor, or to the end. */
function moveItem(groups: readonly SortableGroupOrder[], { item, group, anchor, position = 'after' }: Extract<SortableCommand, { type: 'move-item' }>) {
  return groups.map(({ id, items }) => {
    if (id === group) return { id, items: insertNear(items, item, anchor, position) };
    return { id, items: items.filter((entry) => entry !== item) };
  });
}

/**
 * Applies one command to a saved order and returns the order to save. Throws
 * `SortableCommandError` when the command names something that is not in `defaults`.
 *
 * Saved groups and items that do not exist now (a disabled plugin's page, say) stay in the result,
 * hidden, in their saved spots, so they return to them when they exist again. The command only
 * names shown ids, so the move itself never depends on hidden ones. Set `prune` to drop them.
 * @complexity O(n²) in the ids.
 */
export function applySortableCommand(
  { order, defaults, command }: { order: SortableOrder; defaults: SortableLayout; command: SortableCommand },
  { prune = false }: { prune?: boolean } = {},
): SortableOrder {
  if (command.type === 'reset') return emptySortableOrder();
  checkCommand(mergeSortableOrder({ saved: order, defaults }), command);
  const groups = mergeSortableOrder({ saved: order, defaults }, { keepUnknown: !prune });
  return toSortableOrder({ groups: command.type === 'move-group' ? moveGroup(groups, command) : moveItem(groups, command) });
}

function itemStep(groups: readonly SortableGroupOrder[], item: string, direction: -1 | 1): SortableCommand | undefined {
  const groupIndex = groups.findIndex(({ items }) => items.includes(item));
  const group = groups[groupIndex];
  if (!group) return;
  const sibling = group.items[group.items.indexOf(item) + direction];
  const position = direction < 0 ? 'before' : 'after';
  if (sibling) return { type: 'move-item', item, group: group.id, anchor: sibling, position };
  const neighbor = groups[groupIndex + direction];
  if (!neighbor) return;
  // Past the end of its group, an item moves into the next group, on the side it came from.
  const anchor = direction < 0 ? neighbor.items.at(-1) : neighbor.items[0];
  return { type: 'move-item', item, group: neighbor.id, anchor, position: direction < 0 ? 'after' : 'before' };
}

/**
 * The command that moves a group or item one step up (`-1`) or down (`1`) in a merged order, or
 * nothing at the very start or end.
 */
export function stepSortableCommand(
  { groups, target, direction }: { groups: readonly SortableGroupOrder[]; target: SortableTarget; direction: -1 | 1 },
  _optional: Record<string, never> = {},
): SortableCommand | undefined {
  if (target.kind === 'item') return itemStep(groups, target.id, direction);
  const index = groups.findIndex(({ id }) => id === target.id);
  const neighbor = index < 0 ? undefined : groups[index + direction];
  return neighbor && { type: 'move-group', group: target.id, anchor: neighbor.id, position: direction < 0 ? 'before' : 'after' };
}

/** Commands that move an item to the end of each other group. */
export function itemGroupCommands({ groups, item }: { groups: readonly SortableGroupOrder[]; item: string }, _optional: Record<string, never> = {}): { group: string; command: Extract<SortableCommand, { type: 'move-item' }> }[] {
  return groups.filter(({ items }) => !items.includes(item))
    .map(({ id }) => ({ group: id, command: { type: 'move-item', item, group: id } satisfies SortableCommand }));
}

/** The merged order with an agent handle on every group and item. */
export function describeSortable({ groups }: { groups: readonly SortableGroupOrder[] }, _optional: Record<string, never> = {}): { id: string; handle: string; items: { id: string; handle: string }[] }[] {
  return groups.map(({ id, items }) => ({
    id, handle: sortableHandle({ kind: 'group', id }),
    items: items.map((item) => ({ id: item, handle: sortableHandle({ kind: 'item', id: item }) })),
  }));
}
