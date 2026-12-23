import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { agentHandleProps, agentHandleSegment } from '@jini-ai/core/agent-handles';
import type { ComposerPlusItem, ComposerPlusRow } from '../slots.js';

const MENU_ITEMS = '[role^="menuitem"]:not(:disabled)';

const MENU_MOVES: Record<string, ((index: number, count: number) => number) | undefined> = {
  ArrowDown: (index, count) => (index + 1) % count,
  ArrowUp: (index, count) => (index <= 0 ? count - 1 : index - 1),
  Home: () => 0,
  End: (_index, count) => count - 1,
};

function menuItems(menu: HTMLElement): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>(MENU_ITEMS)].filter(item => item.closest('[role="menu"]') === menu);
}

/** Focus the first enabled item belonging to this menu. */
export function focusFirstMenuItem(menu: HTMLElement | null): void {
  if (menu) menuItems(menu)[0]?.focus();
}

/** Moves focus between the rows of a menu for the arrow, Home and End keys. */
export function moveMenuFocus(event: KeyboardEvent<HTMLElement>): void {
  const move = Object.hasOwn(MENU_MOVES, event.key) ? MENU_MOVES[event.key] : undefined;
  if (!move) return;
  const target = event.target as HTMLElement;
  // Nested menu events also bubble through the outer menu.
  if (target.closest('[role="menu"]') !== event.currentTarget) return;
  const items = menuItems(event.currentTarget);
  if (items.length === 0) return;
  event.preventDefault();
  items[move(items.indexOf(target), items.length)]?.focus();
}

interface ComposerPlusSubmenuProps {
  base?: string | undefined;
  item: ComposerPlusItem;
  onOpen: (item: ComposerPlusItem) => void;
  onRow: (row: ComposerPlusRow) => void;
  t: (key: string) => string;
}

/** A "+" menu row that unfolds its own rows in place, so it fits a narrow screen. */
export function ComposerPlusSubmenu({ base, item, onOpen, onRow, t }: ComposerPlusSubmenuProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const focusFirst = useRef(false);

  useEffect(() => {
    if (!open || !focusFirst.current) return;
    focusFirst.current = false;
    focusFirstMenuItem(list.current);
  }, [open]);

  function toggle(keyboard: boolean) {
    focusFirst.current = keyboard && !open;
    if (!open) onOpen(item);
    setOpen(!open);
  }

  function closeOnKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'Escape') {
      moveMenuFocus(event);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus();
  }

  const action = `extra-${agentHandleSegment({ value: item.id })}`;
  return (
    <div className="jini-composer-plus-submenu">
      <button
        ref={trigger}
        type="button"
        role="menuitem"
        {...agentHandleProps({}, { base, action, role: 'button', label: t(item.label) })}
        className="jini-composer-discovery-item jini-composer-plus-row"
        aria-haspopup="menu"
        aria-expanded={open}
        // A click with no pointer detail came from the keyboard: move focus into the submenu.
        onClick={(event) => toggle(event.detail === 0)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight' || open) return;
          event.preventDefault();
          toggle(true);
        }}
      >
        {item.icon ?? null}
        <span className="jini-composer-plus-row-label">{t(item.label)}</span>
        <span aria-hidden="true">{open ? '\u25BE' : '\u25B8'}</span>
      </button>
      {open ? (
        <div ref={list} className="jini-composer-plus-rows" role="menu" aria-label={t(item.label)} onKeyDown={closeOnKey}>
          {(item.submenu ?? []).map((row) => (
            <button
              key={row.id}
              type="button"
              role={row.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={row.checked}
              {...agentHandleProps({}, { base, action: `${action}-${agentHandleSegment({ value: row.id })}`, role: 'button', label: t(row.label) })}
              className="jini-composer-discovery-item jini-composer-plus-row"
              disabled={row.disabled}
              onClick={() => onRow(row)}
            >
              {row.icon ?? null}
              <span className="jini-composer-plus-row-label">{t(row.label)}</span>
              {row.checked === undefined ? null : <span aria-hidden="true" className="jini-composer-plus-switch" data-on={row.checked} />}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
