import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type RefObject } from 'react';
import { useToolbarFocus } from './roving.hooks.js';
import { visibleCount } from './fit.js';
import { ChromeMenu, type ChromeItem } from './menu.js';

export type ChromeMenuSpec = { key: string; label: string; items: readonly ChromeItem[] };

export function IconButton({ label, pressed, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; pressed?: boolean | undefined }) {
  return <button {...props} type="button" className="jini-office-chrome-icon" title={label} aria-label={label} aria-pressed={pressed}>{children}</button>;
}

/** The menu row above the toolbar: quiet text menus, the save status, then icon buttons. */
export function MenuRow({ menus, status, children, label, backLabel }: {
  menus: readonly ChromeMenuSpec[]; status?: ReactNode; children?: ReactNode; label: string; backLabel?: string;
}) {
  return <div className="jini-office-chrome-menu-row" role="toolbar" aria-label={label}>
    {menus.filter(menu => menu.items.length).map(menu => <ChromeMenu key={menu.key} label={menu.label} trigger={menu.label}
      items={menu.items} className="jini-office-chrome-text" {...backLabel && { backLabel }} />)}
    <span className="jini-office-chrome-spacer" />
    <span className="jini-office-chrome-status" aria-live="polite">{status}</span>
    {children}
  </div>;
}

export type ToolItem = {
  key: string;
  node?: ReactNode;
  separator?: boolean;
  /**
   * A dialog the tool opens. `node` is remounted when the tool moves in or out of "More tools";
   * this is drawn outside the toolbar, so it and what was typed in it stay. Keep its open state
   * above the row, and use a modal or fixed dialog: it is a sibling of the toolbar.
   */
  dialog?: ReactNode;
};

export interface ToolRowProps {
  items: readonly ToolItem[];
  label: string;
  moreLabel: string;
  moreIcon?: ReactNode;
  className?: string;
  /** Controls that stay in view when other tools move into the overflow menu. */
  trailing?: ReactNode;
  useToolbarFocusHook?: typeof useToolbarFocus;
  useToolbarFitHook?: typeof useToolbarFit;
}

const moreWidth = 40;

function useToolbarFit(row: RefObject<HTMLDivElement | null>, items: readonly ToolItem[]) {
  const trailing = useRef<HTMLSpanElement>(null);
  // A tool in "More tools" is not in the row to be measured, so each width is remembered.
  const widths = useRef(new Map<string, number>());
  const [available, setAvailable] = useState(Number.POSITIVE_INFINITY);
  const [reserved, setReserved] = useState(0);
  const [, remeasured] = useState(0);
  useEffect(() => {
    const element = row.current;
    const Resize = element?.ownerDocument.defaultView?.ResizeObserver;
    // Embedded DOM environments may omit resize observation. Keep the full toolbar available.
    if (!element || !Resize) return;
    const observer = new Resize(entries => {
      for (const { target, contentRect } of entries) {
        if (target === element) setAvailable(contentRect.width || Number.POSITIVE_INFINITY);
        else setReserved(contentRect.width);
      }
    });
    observer.observe(element);
    observer.observe(trailing.current!);
    return () => observer.disconnect();
  }, [row]);
  useLayoutEffect(() => {
    let changed = false;
    for (const child of Array.from(row.current?.children ?? [])) {
      const key = child.getAttribute('data-tool');
      const width = (child as HTMLElement).offsetWidth;
      if (!key || !width || widths.current.get(key) === width) continue;
      widths.current.set(key, width);
      changed = true;
    }
    if (changed) remeasured(version => version + 1);
  });
  const measured = items.map(item => ({ width: widths.current.get(item.key) ?? 0, separator: item.separator ?? false }));
  return { trailing, shown: visibleCount(measured, Math.max(0, available - reserved), moreWidth) };
}

/** A toolbar that never wraps. Tools that do not fit move, from the right, into "More tools". */
export function ToolRow({ items, label, moreLabel, moreIcon = '⋯', className, trailing, useToolbarFocusHook = useToolbarFocus,
  useToolbarFitHook = useToolbarFit }: ToolRowProps) {
  const { row, onFocus, onKeyDown } = useToolbarFocusHook();
  const fit = useToolbarFitHook(row, items);
  const draw = (item: ToolItem) => item.separator
    ? <span key={item.key} data-tool={item.key} className="jini-office-chrome-separator" role="separator" aria-orientation="vertical" />
    : <span key={item.key} data-tool={item.key} className="jini-office-chrome-tool">{item.node}</span>;
  const rest = items.slice(fit.shown);
  while (rest[0]?.separator) rest.shift();
  // The toolbar and the dialogs keep their places in this fragment, whichever side a tool is on.
  return <><div ref={row} className={className ? `jini-office-chrome-toolbar ${className}` : "jini-office-chrome-toolbar"} role="toolbar" aria-label={label} onKeyDown={onKeyDown} onFocus={onFocus}>
    {items.slice(0, fit.shown).map(draw)}
    {rest.length > 0 && <span className="jini-office-chrome-more"><ChromeMenu label={moreLabel} trigger={moreIcon}>
      <div className="jini-office-chrome-overflow">{rest.map(draw)}</div>
    </ChromeMenu></span>}
    <span ref={fit.trailing} className="jini-office-chrome-end">{trailing}</span>
  </div>
  {items.map(item => item.dialog ? <Fragment key={item.key}>{item.dialog}</Fragment> : null)}</>;
}
