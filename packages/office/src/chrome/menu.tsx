import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { menuShift, visibleBox, watchVisibleBox } from '../core/menu-fit.js';

export type ChromeItem =
  | { separator: true; key: string }
  | { caption: string; key: string }
  | {
    key: string; label: string; icon?: ReactNode; shortcut?: string | undefined; disabled?: boolean | undefined;
    /** Draws the item as a checkable one. */
    checked?: boolean | undefined;
    run?: (() => void) | undefined;
    /** Replaces the menu with a small form instead of running at once. */
    panel?: ((close: () => void) => ReactNode) | undefined;
  };

/** Keeps a popup inside the area that can be seen. */
function useOnScreen(open: boolean, watched: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const view = element?.ownerDocument.defaultView;
    if (!open || !element || !view) return;
    const place = () => {
      element.style.translate = '';
      const { left, right } = element.getBoundingClientRect();
      const shift = menuShift({ left, right, ...visibleBox(element) });
      if (shift) element.style.translate = `${shift}px`;
    };
    place();
    view.addEventListener('resize', place);
    const unwatch = watchVisibleBox(element, place);
    return () => { view.removeEventListener('resize', place); unwatch(); };
  }, [open, watched]);
  return ref;
}

const focusable = '[role^="menuitem"]:not(:disabled)';

const steps: Readonly<Record<string, (at: number, count: number) => number>> = {
  Home: () => 0,
  End: (_at, count) => count - 1,
  ArrowDown: (at, count) => (at + 1) % count,
  ArrowUp: (at, count) => (at <= 0 ? count : at) - 1,
};

function move(panel: HTMLElement, key: string) {
  const items = Array.from(panel.querySelectorAll<HTMLElement>(focusable));
  if (!items.length) return;
  const at = items.indexOf(panel.ownerDocument.activeElement as HTMLElement);
  items[steps[key]!(at, items.length)]!.focus();
}

export type ChromeMenuProps = {
  label: string;
  /** The trigger's content. A text trigger repeats its label; an icon trigger is named by it. */
  trigger: ReactNode;
  items?: readonly ChromeItem[];
  children?: ReactNode;
  className?: string;
  disabled?: boolean | undefined;
  backLabel?: string;
};

type Checkable = Extract<ChromeItem, { label: string }>;

function MenuEntry({ item, choose }: { item: ChromeItem; choose: (item: Checkable) => void }) {
  if ('separator' in item) return <hr />;
  if ('caption' in item) return <div className="jini-office-chrome-caption" role="presentation">{item.caption}</div>;
  return <button type="button" className="jini-office-chrome-item" tabIndex={-1} disabled={item.disabled}
    role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
    onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
    <span className="jini-office-chrome-item-icon" aria-hidden="true">{item.checked ? '✓' : item.icon}</span>
    <span className="jini-office-chrome-item-label">{item.label}</span>
    {item.shortcut && <span className="jini-office-chrome-shortcut" aria-hidden="true">{item.shortcut}</span>}
  </button>;
}

function ItemForm({ item, backLabel, back, done }: { item: Checkable; backLabel: string; back: () => void; done: () => void }) {
  return <>
    <button type="button" className="jini-office-chrome-item" onClick={back}>‹ {backLabel}</button>
    <div className="jini-office-chrome-caption">{item.label}</div>
    {item.panel!(done)}
  </>;
}

const movingKeys = Object.keys(steps);

function formItem(items: readonly ChromeItem[] | undefined, key: string | undefined) {
  const found = items?.find(item => item.key === key);
  return found && 'panel' in found ? found : undefined;
}

/** A click outside the menu closes it. */
function useOutsideClose(root: RefObject<HTMLDivElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    const owner = root.current?.ownerDocument;
    if (!open || !owner) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(); };
    owner.addEventListener('pointerdown', outside);
    return () => owner.removeEventListener('pointerdown', outside);
  }, [open]);
}

/** Open state, keyboard handling and focus for one popup menu. */
function useMenu(items: ChromeMenuProps['items'], useOnScreenHook = useOnScreen) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<string>();
  const panel = useOnScreenHook(open, form);
  const close = () => { setOpen(false); setForm(undefined); };
  const dismiss = () => { close(); button.current?.focus(); };
  const show = () => { setForm(undefined); setOpen(true); };
  useOutsideClose(root, open, close);
  const arrowsApply = (event: KeyboardEvent) => open && !form && movingKeys.includes(event.key) && Boolean(panel.current?.contains(event.target as Node));
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') return close();
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); return dismiss(); }
    if (!arrowsApply(event)) return;
    event.preventDefault();
    move(panel.current!, event.key);
  };
  const choose = (item: Checkable) => {
    if (item.panel) return setForm(item.key);
    // A keyboard user has focus on the item about to go, so it returns to the button. A
    // mouse press never moved focus here, and the editor keeps its selection.
    if (panel.current?.contains(panel.current.ownerDocument.activeElement)) dismiss(); else close();
    item.run?.();
  };
  const openFromKeyboard = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    show();
    const view = event.currentTarget.ownerDocument.defaultView!;
    view.requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(`${focusable}, button:not(:disabled), input, select`)?.focus());
  };
  return { root, button, panel, open, close, dismiss, show, onKeyDown, choose, openFromKeyboard,
    form: formItem(items, form), back: () => setForm(undefined) };
}

function MenuPanel({ id, label, items, menu, backLabel, children }: {
  id: string; label: string; items: ChromeMenuProps['items']; menu: ReturnType<typeof useMenu>; backLabel: string; children: ReactNode;
}) {
  const role = items && !menu.form ? 'menu' : 'group';
  return <div ref={menu.panel} id={id} data-menu-panel className="jini-office-chrome-panel" role={role} aria-label={label}
    onClick={event => { if (event.target instanceof Element && event.target.closest('[data-close-menu]')) menu.close(); }}>
    {menu.form ? <ItemForm item={menu.form} backLabel={backLabel} back={menu.back} done={menu.dismiss} /> : <>
      {items?.map(item => <MenuEntry key={item.key} item={item} choose={menu.choose} />)}
      {children}
    </>}
  </div>;
}

/** A button that opens a keyboard accessible popup menu. */
export function ChromeMenu({ label, trigger, items, children, className = 'jini-office-chrome-icon', disabled, backLabel = 'Back',
  useMenuHook = useMenu }: ChromeMenuProps & { useMenuHook?: typeof useMenu }) {
  const id = useId();
  const menu = useMenuHook(items);
  const popup = items ? 'menu' : 'dialog';
  return <div ref={menu.root} className="jini-office-chrome-menu" onKeyDown={menu.onKeyDown}>
    <button ref={menu.button} type="button" className={className} title={label} aria-label={label} disabled={disabled}
      aria-haspopup={popup} aria-expanded={menu.open} aria-controls={menu.open ? id : undefined}
      onMouseDown={event => event.preventDefault()} onClick={menu.open ? menu.close : menu.show} onKeyDown={menu.openFromKeyboard}>{trigger}</button>
    {menu.open && <MenuPanel id={id} label={label} items={items} menu={menu} backLabel={backLabel}>{children}</MenuPanel>}
  </div>;
}
