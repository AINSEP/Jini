import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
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

export type ToolItem = { key: string; node?: ReactNode; separator?: boolean };

const moreWidth = 40;

function arrows(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const view = event.currentTarget.ownerDocument.defaultView!;
  if (!(event.target instanceof view.HTMLButtonElement) || event.target.closest('[data-menu-panel]')) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    .filter(button => !button.closest('[data-menu-panel]'));
  const at = buttons.indexOf(event.target);
  if (at < 0) return;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (at + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
  event.preventDefault();
  buttons[next]!.focus();
}

/** A toolbar that never wraps. Tools that do not fit move, from the right, into "More tools". */
export function ToolRow({ items, label, moreLabel, moreIcon = '⋯' }: { items: readonly ToolItem[]; label: string; moreLabel: string; moreIcon?: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  // A tool in "More tools" is not in the row to be measured, so each width is remembered.
  const widths = useRef(new Map<string, number>());
  const [available, setAvailable] = useState(Number.POSITIVE_INFINITY);
  const [, remeasured] = useState(0);
  useEffect(() => {
    const element = row.current;
    const Resize = element?.ownerDocument.defaultView?.ResizeObserver;
    // Embedded DOM environments may omit resize observation. Keep the full toolbar available.
    if (!element || !Resize) return;
    const observer = new Resize(([entry]) => setAvailable(entry?.contentRect.width || Number.POSITIVE_INFINITY));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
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
  const shown = visibleCount(items.map(item => ({ width: widths.current.get(item.key) ?? 0, separator: item.separator ?? false })), available, moreWidth);
  const draw = (item: ToolItem) => item.separator
    ? <span key={item.key} data-tool={item.key} className="jini-office-chrome-separator" role="separator" />
    : <span key={item.key} data-tool={item.key} className="jini-office-chrome-tool">{item.node}</span>;
  const rest = items.slice(shown);
  while (rest[0]?.separator) rest.shift();
  return <div ref={row} className="jini-office-chrome-toolbar" role="toolbar" aria-label={label} onKeyDown={arrows}>
    {items.slice(0, shown).map(draw)}
    {rest.length > 0 && <span className="jini-office-chrome-more"><ChromeMenu label={moreLabel} trigger={moreIcon}>
      <div className="jini-office-chrome-overflow">{rest.map(draw)}</div>
    </ChromeMenu></span>}
  </div>;
}
