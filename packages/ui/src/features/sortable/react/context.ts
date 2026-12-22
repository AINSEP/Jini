/**
 * @file What `<SortableGroups>` shares with its `<SortableGroup>` and `<SortableItem>` children.
 */
import { createContext, useContext, type ReactElement } from 'react';
import type { SortableCommand, SortableGroupOrder, SortableTarget } from '../index.js';
import type { SortableTranslate } from './translate.js';

export type MenuRequest = { target: SortableTarget; x: number; y: number };

export interface SortableNavValue {
  /** The order on screen: the saved order, or the preview while an item is dragged across groups. */
  groups: readonly SortableGroupOrder[];
  items: ReadonlyMap<string, ReactElement>;
  labels: ReadonlyMap<string, string>;
  closed: readonly string[];
  disabled: boolean;
  /** False when the host turned the move menu off. */
  hasMenu: boolean;
  translate: SortableTranslate;
  /** A closed group an item is being dragged onto: the item will go first in it. */
  dropInto: string | undefined;
  /** True while anything is being dragged, so the menu buttons hide. */
  dragging: boolean;
  openMenu: (request: MenuRequest) => void;
  commit: (command: SortableCommand, target: SortableTarget, options?: { focus?: boolean }) => void;
}

export const SortableNavContext = createContext<SortableNavValue | null>(null);

export function useSortableNav(): SortableNavValue {
  const value = useContext(SortableNavContext);
  if (!value) throw new Error('<SortableGroup> and <SortableItem> must be rendered inside <SortableGroups>.');
  return value;
}

/** The handle's label, or the id when the host gave none. */
export function labelOf(value: Pick<SortableNavValue, 'labels'>, target: SortableTarget): string {
  return value.labels.get(`${target.kind}:${target.id}`) ?? target.id;
}

/** The row element for a group or item handle inside `root`. */
export function rowElement(root: ParentNode | null | undefined, handle: string): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`[data-handle="${CSS.escape(handle)}"]`) ?? null;
}

const FOCUSABLE = 'a[href]:not([data-part]), button:not([data-part]), [tabindex]:not([tabindex="-1"]):not([data-part])';

/** The host's own focusable element inside a row (its link or heading button). */
export function rowFocusable(row: Element | null): HTMLElement | null {
  return row?.querySelector<HTMLElement>(FOCUSABLE) ?? null;
}
