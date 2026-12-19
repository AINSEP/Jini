/**
 * @file Reads the `<SortableGroup>` and `<SortableItem>` children a host renders in their default
 * order, so `<SortableGroups>` can show the same elements in the saved order instead.
 */
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { sortableHandle, type SortableLayout } from '../index.js';

/** The props `collectSortable` reads from a group element. */
export interface CollectedGroupProps { id: string; label: string; collapsed?: boolean | undefined; children?: ReactNode }
/** The props `collectSortable` reads from an item element. */
export interface CollectedItemProps { id: string; label: string }

export interface SortableChildren {
  /** The groups and items in the order the host rendered them: the default order. */
  layout: SortableLayout;
  groups: Map<string, ReactElement<CollectedGroupProps>>;
  items: Map<string, ReactElement<CollectedItemProps>>;
  /** Label by handle (`group:<id>` / `item:<id>`), for menus and announcements. */
  labels: Map<string, string>;
  /** Ids of groups rendered with `collapsed`. */
  closed: string[];
}

function elementsOf<P>(children: ReactNode, type: unknown): ReactElement<P>[] {
  return Children.toArray(children).filter((child): child is ReactElement<P> => isValidElement(child) && child.type === type);
}

/**
 * Collects groups and items by component type. Each element is re-keyed by its id so it keeps its
 * state when the saved order moves it, even into another group.
 * Only direct children are collected, so fragments and custom component wrappers are not traversed.
 * @complexity O(n) in the children.
 */
export function collectSortable(
  { children, groupType, itemType }: { children: ReactNode; groupType: unknown; itemType: unknown },
  _optional: Record<string, never> = {},
): SortableChildren {
  const result: SortableChildren = { layout: [], groups: new Map(), items: new Map(), labels: new Map(), closed: [] };
  const layout: { id: string; items: string[] }[] = [];
  for (const group of elementsOf<CollectedGroupProps>(children, groupType)) {
    const { id, label, collapsed } = group.props;
    result.groups.set(id, cloneElement(group, { key: id }));
    result.labels.set(sortableHandle({ kind: 'group', id }), label);
    if (collapsed) result.closed.push(id);
    const items = elementsOf<CollectedItemProps>(group.props.children, itemType);
    for (const item of items) {
      result.items.set(item.props.id, cloneElement(item, { key: item.props.id }));
      result.labels.set(sortableHandle({ kind: 'item', id: item.props.id }), item.props.label);
    }
    layout.push({ id, items: items.map((item) => item.props.id) });
  }
  result.layout = layout;
  return result;
}
