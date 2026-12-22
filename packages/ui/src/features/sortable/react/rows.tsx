/**
 * @file `<SortableGroup>` and `<SortableItem>`: headless wrappers around the host's own heading and
 * row elements. They add drag listeners, `data-part` / `data-handle` hooks for styling and agents,
 * the "…" menu button, and the menu and Alt+Arrow keys.
 */
import { useSortable, SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useLayoutEffect, useRef, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { sortableHandle, stepSortableCommand, type SortableTarget } from '../index.js';
import { labelOf, rowFocusable, useSortableNav, type SortableNavValue } from './context.js';

const KEY_SHORTCUTS = 'Shift+F10 Alt+ArrowUp Alt+ArrowDown';
const MOVE_SHORTCUTS = 'Alt+ArrowUp Alt+ArrowDown';
type Listeners = Record<string, ((event: never) => void) | undefined> | undefined;

function keyAction(event: KeyboardEvent): 'menu' | -1 | 1 | undefined {
  if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') return 'menu';
  if (!event.altKey) return undefined;
  return event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : undefined;
}

function menuAt(row: HTMLElement) {
  const rect = row.getBoundingClientRect();
  return { x: rect.left + 16, y: rect.bottom + 2 };
}

/** Shift+F10, the Menu key and right-click open the menu; Alt+ArrowUp/Down move the row one step. */
function useRowKeys(nav: SortableNavValue, target: SortableTarget, listeners: Listeners) {
  const sensorKeyDown = listeners?.['onKeyDown'] as ((event: KeyboardEvent) => void) | undefined;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const action = nav.disabled ? undefined : keyAction(event);
    if (!action || (action === 'menu' && !nav.hasMenu)) { sensorKeyDown?.(event); return; }
    event.preventDefault();
    event.stopPropagation();
    if (action === 'menu') { nav.openMenu({ target, ...menuAt(event.currentTarget) }); return; }
    const command = stepSortableCommand({ groups: nav.groups, target, direction: action });
    if (command) nav.commit(command, target, { focus: true });
  };
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (!nav.hasMenu || nav.disabled || nav.dragging) return;
    event.preventDefault();
    event.stopPropagation();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    nav.openMenu({ target, ...(keyboard ? menuAt(event.currentTarget) : { x: event.clientX, y: event.clientY }) });
  };
  return { ...listeners, onKeyDown, onContextMenu };
}

/** Puts the drag instructions and shortcuts on the host's own focusable element in the row. */
function useDescribeFocusable({ row, describedBy, enabled, shortcuts }: {
  row: RefObject<HTMLElement | null>; describedBy: string | undefined; enabled: boolean; shortcuts: string;
}): void {
  useLayoutEffect(() => {
    const container = row.current;
    if (!container || !enabled) return;
    let current: HTMLElement | null = null;
    let cleanup: (() => void) | undefined;
    const rebind = () => {
      const focusable = rowFocusable(container);
      if (focusable === current) return;
      cleanup?.();
      current = focusable;
      cleanup = undefined;
      if (!focusable) return;
      const restoreDescription = describedBy
        ? addFocusableTokens({ focusable, attribute: 'aria-describedby', additions: describedBy }) : undefined;
      const restoreShortcuts = addFocusableTokens({ focusable, attribute: 'aria-keyshortcuts', additions: shortcuts });
      cleanup = () => { restoreDescription?.(); restoreShortcuts?.(); };
    };
    // Host content can replace the focusable element while the row wrapper stays the same.
    rebind();
    const observer = new MutationObserver(rebind);
    observer.observe(container, { subtree: true, childList: true, attributeFilter: ['href', 'tabindex', 'data-part'] });
    return () => { observer.disconnect(); cleanup?.(); };
  }, [row, describedBy, enabled, shortcuts]);
}

function addFocusableTokens({ focusable, attribute, additions }: {
  focusable: HTMLElement; attribute: 'aria-describedby' | 'aria-keyshortcuts'; additions: string;
}): (() => void) | undefined {
  const tokens = (value: string | null): string[] => value?.match(/\S+/g) ?? [];
  const previous = focusable.getAttribute(attribute);
  const existing = tokens(previous);
  const added = [...new Set(tokens(additions))].filter(token => !existing.includes(token));
  if (added.length === 0) return;
  const next = [previous, ...added].filter(Boolean).join(' ');
  focusable.setAttribute(attribute, next);
  return () => {
    // React can apply a newer host value before the layout effect cleans up.
    const current = focusable.getAttribute(attribute);
    const currentTokens = tokens(current);
    const retained = currentTokens.filter(token => !added.includes(token));
    if (retained.length === currentTokens.length) return;
    const restored = current === next ? previous : retained.join(' ') || null;
    if (restored === null) focusable.removeAttribute(attribute);
    else focusable.setAttribute(attribute, restored);
  };
}

function MenuButton({ nav, target }: { nav: SortableNavValue; target: SortableTarget }) {
  if (!nav.hasMenu || nav.disabled || nav.dragging) return null;
  const name = nav.translate('More options for {name}', { name: labelOf(nav, target) });
  return <button type="button" className="jini-sortable-menu-button" data-part="menu-button" tabIndex={-1} aria-haspopup="menu" aria-label={name} title={name}
    onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); nav.openMenu({ target, x: rect.left, y: rect.bottom + 2 }); }}>
    <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" />
    </svg>
  </button>;
}

function useRow(target: SortableTarget) {
  const nav = useSortableNav();
  const handle = sortableHandle(target);
  const sortable = useSortable({ id: handle, disabled: nav.disabled, data: target });
  const row = useRef<HTMLElement | null>(null);
  useDescribeFocusable({ row, describedBy: sortable.attributes['aria-describedby'], enabled: !nav.disabled, shortcuts: nav.hasMenu ? KEY_SHORTCUTS : MOVE_SHORTCUTS });
  const style = { transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition };
  const handlers = useRowKeys(nav, target, nav.disabled ? undefined : sortable.listeners as Listeners);
  const activator = (node: HTMLElement | null) => { row.current = node; sortable.setActivatorNodeRef(node); };
  return { nav, handle, sortable, style, handlers, activator };
}

export interface SortableItemProps {
  id: string;
  /** Plain-text name for the menu and announcements. */
  label: string;
  className?: string | undefined;
  children?: ReactNode;
  useRowHook?: typeof useRow | undefined;
}

/** One reorderable row. `children` is the host's own row (a link, usually), unchanged. */
export function SortableItem({ id, className, children, useRowHook = useRow }: SortableItemProps): ReactNode {
  const { nav, handle, sortable, style, handlers, activator } = useRowHook({ kind: 'item', id });
  const ref = (node: HTMLDivElement | null) => { sortable.setNodeRef(node); activator(node); };
  return <div ref={ref} className={['jini-sortable-item', className].filter(Boolean).join(' ')} data-part="item" data-handle={handle}
    data-dragging={sortable.isDragging || undefined} style={style} {...handlers}>
    {children}
    <MenuButton nav={nav} target={{ kind: 'item', id }} />
  </div>;
}

export interface SortableGroupProps {
  id: string;
  label: string;
  /** The host's own heading: a toggle button, or plain text. */
  header: ReactNode;
  /** A collapsed group hides its items; an item dropped on it goes first. */
  collapsed?: boolean | undefined;
  className?: string | undefined;
  /** Props for the element that holds the items (an `id` for `aria-controls`, a class). */
  itemsProps?: HTMLAttributes<HTMLDivElement> | undefined;
  children?: ReactNode;
  useRowHook?: typeof useRow | undefined;
}

function GroupItems({ id, collapsed, itemsProps, useSortableNavHook = useSortableNav }:
  Pick<SortableGroupProps, 'id' | 'collapsed' | 'itemsProps'> & { useSortableNavHook?: typeof useSortableNav }) {
  const nav = useSortableNavHook();
  const ids = nav.groups.find((group) => group.id === id)?.items ?? [];
  return <div {...itemsProps} data-part="items" hidden={collapsed || undefined}>
    {!collapsed && <SortableContext id={sortableHandle({ kind: 'group', id })} items={ids.map((item) => sortableHandle({ kind: 'item', id: item }))}
      strategy={verticalListSortingStrategy}>
      {ids.map((item) => nav.items.get(item))}
    </SortableContext>}
  </div>;
}

/**
 * A reorderable group: the host's heading plus its `<SortableItem>` children, which
 * `<SortableGroups>` renders in the saved order (including items moved here from other groups).
 */
export function SortableGroup({ id, header, collapsed, className, itemsProps, useRowHook = useRow }: SortableGroupProps): ReactNode {
  const { nav, handle, sortable, style, handlers, activator } = useRowHook({ kind: 'group', id });
  return <div ref={sortable.setNodeRef} className={['jini-sortable-group', className].filter(Boolean).join(' ')} data-part="group" data-handle={handle}
    data-dragging={sortable.isDragging || undefined} data-collapsed={collapsed || undefined} data-drop={nav.dropInto === id ? 'inside' : undefined} style={style}>
    <div ref={activator} className="jini-sortable-header" data-part="header" {...handlers}>
      {header}
      <MenuButton nav={nav} target={{ kind: 'group', id }} />
    </div>
    <GroupItems id={id} collapsed={collapsed} itemsProps={itemsProps} />
  </div>;
}
