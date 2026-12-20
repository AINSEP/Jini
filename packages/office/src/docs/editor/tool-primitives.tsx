import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDownIcon } from './tiptap-ui/icons.js';

export function ToolButton({ label, icon, onClick, pressed, disabled }: {
  label: string; icon: ReactNode; onClick: () => void; pressed?: boolean | undefined; disabled?: boolean;
}) {
  return <button type="button" className="jini-office-docs-simple-tool" title={label} aria-label={label} aria-pressed={pressed}
    disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>{icon}</button>;
}

export function ToolMenu({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return <div ref={root} className="jini-office-docs-simple-menu">
    <button ref={trigger} type="button" className="jini-office-docs-simple-tool" title={label} aria-label={label} aria-expanded={open}
      aria-controls={open ? panel : undefined} onKeyDown={(event) => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        setOpen(true);
        requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-menu-panel] :is(button,input,select)')?.focus());
      }} onMouseDown={(event) => event.preventDefault()} onClick={() => setOpen(!open)}>
      {icon}<ChevronDownIcon className="jini-office-docs-menu-chevron" />
    </button>
    {open && <div data-menu-panel id={panel} className="jini-office-docs-simple-menu-panel" aria-label={label} onClick={(event) => {
      if (event.target instanceof Element && event.target.closest('[data-close-menu]')) setOpen(false);
    }}>{children}</div>}
  </div>;
}

export function MenuAction({ name, run, active }: { name: string; run: () => void; active?: boolean }) {
  return <button type="button" data-close-menu aria-pressed={active} onMouseDown={(event) => event.preventDefault()} onClick={run}>{name}</button>;
}
