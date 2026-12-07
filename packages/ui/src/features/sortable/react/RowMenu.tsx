/**
 * @file The keyboard and right-click alternative to dragging: Move up, Move down, Move to group ▸
 * and Reset order, as an ARIA menu with arrow, Home and End keys and a submenu.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { itemGroupCommands, stepSortableCommand, type SortableCommand } from '../index.js';
import { labelOf, type MenuRequest, type SortableNavValue } from './context.js';

type Entry = { key: string; label?: string; disabled?: boolean; submenu?: boolean; expanded?: boolean; run?: () => void };

function menuItems(menu: HTMLElement | null) {
  return [...menu?.querySelectorAll<HTMLElement>(':scope > [role="menuitem"]') ?? []];
}

const steps: Record<string, (current: number, count: number) => number> = {
  ArrowDown: (current, count) => (current + 1) % count,
  ArrowUp: (current, count) => (current - 1 + count) % count,
  Home: () => 0,
  End: (_current, count) => count - 1,
};

function navigate(event: KeyboardEvent<HTMLElement>) {
  const items = menuItems(event.currentTarget);
  const step = steps[event.key];
  if (!step || !items.length) return false;
  event.preventDefault();
  items[step(Math.max(0, items.indexOf(document.activeElement as HTMLElement)), items.length)]?.focus();
  return true;
}

function useClampedPosition(menu: RefObject<HTMLDivElement | null>, x: number, y: number) {
  const [position, setPosition] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const rect = menu.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition({
      left: Math.max(4, Math.min(x, window.innerWidth - rect.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - rect.height - 4)),
    });
  }, [menu, x, y]);
  return position;
}

function MenuList({ entries, label, x, y, menu, onKeyDown, useClampedPositionHook = useClampedPosition }: {
  entries: Entry[]; label: string; x: number; y: number; menu: RefObject<HTMLDivElement | null>;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void; useClampedPositionHook?: typeof useClampedPosition;
}) {
  const position = useClampedPositionHook(menu, x, y);
  useEffect(() => { menuItems(menu.current).find((item) => !item.hasAttribute('aria-disabled'))?.focus(); }, [menu]);
  return createPortal(<div ref={menu} role="menu" aria-label={label} className="jini-sortable-menu" data-part="menu" style={position} onKeyDown={onKeyDown}>
    {entries.map((entry) => entry.label === undefined ? <div role="separator" key={entry.key} /> : (
      <button type="button" role="menuitem" key={entry.key} tabIndex={-1} aria-disabled={entry.disabled || undefined}
        aria-haspopup={entry.submenu ? 'menu' : undefined} aria-expanded={entry.submenu ? entry.expanded : undefined}
        onClick={() => { if (!entry.disabled) entry.run?.(); }}>
        <span>{entry.label}</span>{entry.submenu && <span aria-hidden="true">›</span>}
      </button>
    ))}
  </div>, document.body);
}

function useOutsideClose(menus: RefObject<HTMLDivElement | null>[], close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const down = (event: PointerEvent) => {
      if (!menus.some(({ current }) => current?.contains(event.target as Node))) latest.current();
    };
    window.addEventListener('pointerdown', down, { capture: true });
    return () => window.removeEventListener('pointerdown', down, { capture: true });
  }, [menus]);
}

function useSubmenu(menu: RefObject<HTMLDivElement | null>) {
  const [position, setPosition] = useState<{ x: number; y: number }>();
  const trigger = () => menu.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
  return {
    position,
    open: () => {
      const rect = trigger()?.getBoundingClientRect();
      if (rect) setPosition({ x: rect.right - 4, y: rect.top - 4 });
    },
    close: () => { setPosition(undefined); trigger()?.focus(); },
  };
}

function mainEntries(nav: SortableNavValue, { target }: MenuRequest, act: (command: SortableCommand | undefined) => () => void, submenu: ReturnType<typeof useSubmenu>, reset: () => void): Entry[] {
  const { translate: t, groups } = nav;
  const up = stepSortableCommand({ groups, target, direction: -1 });
  const down = stepSortableCommand({ groups, target, direction: 1 });
  const canChangeGroup = target.kind === 'item' && itemGroupCommands({ groups, item: target.id }).length > 0;
  return [
    { key: 'up', label: t('Move up'), disabled: !up, run: act(up) },
    { key: 'down', label: t('Move down'), disabled: !down, run: act(down) },
    ...canChangeGroup ? [{ key: 'to', label: t('Move to group'), submenu: true, expanded: Boolean(submenu.position), run: submenu.open }] : [],
    { key: 'separator' },
    { key: 'reset', label: t('Reset order'), run: reset },
  ];
}

function useMenuKeys(onClose: (restoreFocus: boolean) => void, submenu: ReturnType<typeof useSubmenu>) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (navigate(event)) return;
    if (event.key === 'Tab') onClose(false);
    if (event.key === 'Escape') { event.preventDefault(); onClose(true); }
    if (event.key === 'ArrowRight' && document.activeElement?.getAttribute('aria-haspopup') === 'menu') { event.preventDefault(); submenu.open(); }
  };
  const onSubmenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (navigate(event)) return;
    if (event.key === 'Tab') onClose(false);
    if (event.key === 'Escape' || event.key === 'ArrowLeft') { event.preventDefault(); submenu.close(); }
  };
  return { onKeyDown, onSubmenuKeyDown };
}

function useRowMenu(onClose: (restoreFocus: boolean) => void) {
  const main = useRef<HTMLDivElement>(null);
  const second = useRef<HTMLDivElement>(null);
  const [menus] = useState(() => [main, second]);
  const submenu = useSubmenu(main);
  useOutsideClose(menus, () => onClose(false));
  const keys = useMenuKeys(onClose, submenu);
  return { main, second, submenu, keys };
}

/** The open move menu for one group or item. Closing with Escape returns focus to the row. */
export function RowMenu({ nav, request, onClose, useRowMenuHook = useRowMenu }: {
  nav: SortableNavValue; request: MenuRequest; onClose: (restoreFocus: boolean) => void; useRowMenuHook?: typeof useRowMenu;
}): ReactNode {
  const { target } = request;
  const t = nav.translate;
  const { main, second, submenu, keys } = useRowMenuHook(onClose);
  const act = (command: SortableCommand | undefined) => () => { if (command) { onClose(false); nav.commit(command, target, { focus: true }); } };
  const reset = () => { onClose(true); nav.commit({ type: 'reset' }, target); };
  const targets = target.kind === 'item' ? itemGroupCommands({ groups: nav.groups, item: target.id }) : [];
  return <>
    <MenuList entries={mainEntries(nav, request, act, submenu, reset)} label={t('{name} options', { name: labelOf(nav, target) })}
      x={request.x} y={request.y} menu={main} onKeyDown={keys.onKeyDown} />
    {submenu.position && <MenuList entries={targets.map(({ group, command }) => ({ key: group, label: labelOf(nav, { kind: 'group', id: group }), run: act(command) }))}
      label={t('Move to group')} x={submenu.position.x} y={submenu.position.y} menu={second} onKeyDown={keys.onSubmenuKeyDown} />}
  </>;
}
