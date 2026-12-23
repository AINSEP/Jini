import type { AdminMenuItem } from "../api/menus-api.types.js";

/**
 * @file The menu editor's draft-item factory and immutable tree operations, moved out of
 * `use-menu-editor.hooks.ts` with the state actions they implement (`changeAt`/`removeAt`/
 * `addChildAt`/`moveAt`/`addRootItem`). Pure: no React, no host module.
 */

/** Draft item IDs retain their browser UUID / timestamp fallback with controllable entropy. */
export interface MenuItemIdSource {
  crypto?: Partial<Pick<Crypto, "randomUUID">>;
  nowMs: () => number;
  random: () => number;
}

/** A blank URL item with a fresh draft id. */
export function newItem({ source }: { source: MenuItemIdSource }, _optional = {}): AdminMenuItem {
  const id = source.crypto?.randomUUID?.() ?? `item-${source.nowMs()}-${source.random().toString(36).slice(2)}`;
  return { id, label: "", target: { kind: "url", href: "" } };
}

// ---------------------------------------------------------------------------
// Immutable tree operations over a `path` (array of sibling indices from the
// root down to the target node). The tree is bounded (menu-service.ts caps
// depth at 5, item count at 500), so plain recursive rebuilds are fine —
// no need for an index/map structure at this scale.
// ---------------------------------------------------------------------------

export function mapAtPath(
  { items, path, fn }: { items: AdminMenuItem[]; path: number[]; fn: (item: AdminMenuItem) => AdminMenuItem },
  _optional = {},
): AdminMenuItem[] {
  if (path.length === 0) return items;
  const [index, ...rest] = path;
  return items.map((item, i) => {
    if (i !== index) return item;
    if (rest.length === 0) return fn(item);
    return { ...item, children: mapAtPath({ items: item.children ?? [], path: rest, fn: fn }) };
  });
}

export function removeAtPath({ items, path }: { items: AdminMenuItem[]; path: number[] }, _optional = {}): AdminMenuItem[] {
  if (path.length === 0) return items;
  const index = path[path.length - 1];
  if (path.length === 1) return items.filter((_, i) => i !== index);
  return mapAtPath({ items, path: path.slice(0, -1), fn: (parent) => ({
    ...parent, children: (parent.children ?? []).filter((_, i) => i !== index),
  }) });
}

export function addChildAtPath({ items, path, createItem }: { items: AdminMenuItem[]; path: number[]; createItem: () => AdminMenuItem }, _optional = {}): AdminMenuItem[] {
  if (path.length === 0) return [...items, createItem()];
  return mapAtPath({ items, path, fn: (parent) => ({ ...parent, children: [...(parent.children ?? []), createItem()] }) });
}

function getChildrenAtPath({ items, path }: { items: AdminMenuItem[]; path: number[] }, _optional = {}): AdminMenuItem[] {
  if (path.length === 0) return items;
  // The `= 0` default never applies (the empty path returned above); it only types `index`.
  const [index = 0, ...rest] = path;
  return getChildrenAtPath({ items: items[index]?.children ?? [], path: rest });
}

export function moveAtPath({ items, path, direction }: { items: AdminMenuItem[]; path: number[]; direction: -1 | 1 }, _optional = {}): AdminMenuItem[] {
  const parentPath = path.slice(0, -1);
  const index = path[path.length - 1];
  const siblings = getChildrenAtPath({ items: items, path: parentPath });
  // Every caller passes an item's own (non-empty) path; the guard only types `index`.
  if (index === undefined) return items;
  const target = index + direction;
  if (target < 0 || target >= siblings.length) return items;
  const reordered = [...siblings];
  [reordered[index], reordered[target]] = [reordered[target] as AdminMenuItem, reordered[index] as AdminMenuItem];
  // Root moves replace the list itself; nested moves replace one parent's children through
  // `mapAtPath`. (A dedicated `setChildrenAtPath` walker used to do this with its own
  // `item.children ?? []` fallback, which could never run: reaching here means `siblings` had
  // `target` in range, so every ancestor on `parentPath` already has a children array.)
  if (parentPath.length === 0) return reordered;
  return mapAtPath({ items: items, path: parentPath, fn: (parent) => ({ ...parent, children: reordered }) });
}

type DropPosition = "before" | "inside" | "after";

function pathAfterRemoval(to: number[], sourceParent: number[], sourceIndex: number): number[] {
  const target = [...to];
  const depth = sourceParent.length;
  const sibling = target[depth];
  // Removing a sibling ahead of the target changes that part of its path by one.
  if (sibling !== undefined && sibling > sourceIndex && sourceParent.every((index, indexDepth) => target[indexDepth] === index)) {
    target[depth] = sibling - 1;
  }
  return target;
}

/** Move one subtree relative to a destination in the original tree. */
export function moveToPath({ items, from, to, position }: {
  items: AdminMenuItem[]; from: number[]; to: number[]; position: DropPosition;
}): AdminMenuItem[] {
  if (from.length === 0 || to.length === 0 || from.every((index, depth) => to[depth] === index)) return items;
  const sourceIndex = from.at(-1)!;
  const sourceParent = from.slice(0, -1);
  const source = getChildrenAtPath({ items, path: sourceParent })[sourceIndex];
  if (!source || !getChildrenAtPath({ items, path: to.slice(0, -1) })[to.at(-1)!]) return items;

  const removed = removeAtPath({ items, path: from });
  const target = pathAfterRemoval(to, sourceParent, sourceIndex);
  if (position === "inside") return addChildAtPath({ items: removed, path: target, createItem: () => source });
  const index = target.pop()! + Number(position === "after");
  const insert = (siblings: AdminMenuItem[]) => [...siblings.slice(0, index), source, ...siblings.slice(index)];
  return target.length === 0 ? insert(removed) : mapAtPath({
    items: removed, path: target, fn: parent => ({ ...parent, children: insert(parent.children ?? []) }),
  });
}
