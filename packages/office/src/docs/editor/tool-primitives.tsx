import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { EditorCopy } from './copy.js';
import { ChevronDownIcon } from './tiptap-ui/icons.js';

export function ToolButton({ label, icon, onClick, pressed, disabled }: {
  label: string; icon: ReactNode; onClick: () => void; pressed?: boolean | undefined; disabled?: boolean;
}) {
  const text = useContext(EditorCopy)(label);
  return <button type="button" className="jini-office-docs-simple-tool" title={text} aria-label={text} aria-pressed={pressed}
    disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>{icon}</button>;
}

/** How far to move a panel spanning `left`..`right` so it stays `gap` inside a window `width` wide. */
export function menuShift({ left, right, width, gap = 8 }: { left: number; right: number; width: number; gap?: number }) {
  // The left edge wins when the panel is wider than the window, so its labels stay readable.
  return Math.max(gap - left, Math.min(0, width - gap - right));
}

/** The trigger can sit near either edge after the toolbar wraps, so an open panel is moved back inside the window. */
function useOnScreen(open: boolean) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = panel.current;
    const view = element?.ownerDocument.defaultView;
    if (!open || !element || !view) return;
    const place = () => {
      element.style.translate = '';
      const { left, right } = element.getBoundingClientRect();
      const shift = menuShift({ left, right, width: element.ownerDocument.documentElement.clientWidth });
      if (shift) element.style.translate = `${shift}px`;
    };
    place();
    view.addEventListener('resize', place);
    return () => view.removeEventListener('resize', place);
  }, [open]);
  return panel;
}

export function ToolMenu({ label, icon, children, useOnScreenHook = useOnScreen }: { label: string; icon: ReactNode; children: ReactNode; useOnScreenHook?: typeof useOnScreen }) {
  const text = useContext(EditorCopy)(label);
  const panel = useId();
  const [open, setOpen] = useState(false);
  const onScreen = useOnScreenHook(open);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const owner = root.current?.ownerDocument;
    if (!open || !owner) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      if (root.current?.contains(owner.activeElement)) trigger.current?.focus();
    };
    owner.addEventListener('pointerdown', outside);
    owner.addEventListener('keydown', escape);
    return () => {
      owner.removeEventListener('pointerdown', outside);
      owner.removeEventListener('keydown', escape);
    };
  }, [open]);
  return <div ref={root} className="jini-office-docs-simple-menu">
    <button ref={trigger} type="button" className="jini-office-docs-simple-tool" title={text} aria-label={text} aria-expanded={open}
      aria-controls={open ? panel : undefined} onKeyDown={(event) => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        setOpen(true);
        requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-menu-panel] :is(button,input,select)')?.focus());
      }} onMouseDown={(event) => event.preventDefault()} onClick={() => setOpen(!open)}>
      {icon}<ChevronDownIcon className="jini-office-docs-menu-chevron" />
    </button>
    {open && <div ref={onScreen} data-menu-panel id={panel} className="jini-office-docs-simple-menu-panel" aria-label={text} onClick={(event) => {
      if (event.target instanceof Element && event.target.closest('[data-close-menu]')) setOpen(false);
    }}>{children}</div>}
  </div>;
}

export function MenuAction({ name, vars, run, active }: { name: string; vars?: Record<string, string | number> | undefined; run: () => void; active?: boolean }) {
  const text = useContext(EditorCopy)(name, vars);
  return <button type="button" data-close-menu aria-pressed={active} onMouseDown={(event) => event.preventDefault()} onClick={run}>{text}</button>;
}
