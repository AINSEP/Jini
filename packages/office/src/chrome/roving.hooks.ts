import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from 'react';

const controls = 'button, select, input:not([type="hidden"]), a[href], summary, [data-toolbar-control]';
const excluded = '[hidden], [inert], [data-menu-panel], [data-toolbar-popup]';

function enabled(row: HTMLElement): HTMLElement[] {
  return Array.from(row.querySelectorAll<HTMLElement>(controls)).filter(control =>
    !control.matches(':disabled, [aria-disabled="true"]') && !control.closest(excluded));
}

function destination(key: string, current: number, count: number, rtl: boolean) {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const step = (key === 'ArrowLeft') === rtl ? 1 : -1;
  return (current + step + count) % count;
}

function tabStop(row: HTMLElement, preferred: HTMLElement | null) {
  const candidates = enabled(row);
  const active = preferred && candidates.includes(preferred) ? preferred : candidates[0];
  for (const control of row.querySelectorAll<HTMLElement>(controls)) {
    // Popup controls keep the keyboard behavior of their own widget.
    if (control.closest('[data-menu-panel], [data-toolbar-popup]')) continue;
    control.tabIndex = control === active ? 0 : -1;
  }
  return active ?? null;
}

export function useToolbarFocus() {
  const row = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const element = row.current!;
    const sync = () => { active.current = tabStop(element, active.current); };
    sync();
    // Editors change command availability and move controls into overflow independently of the bar.
    const Observer = element.ownerDocument.defaultView?.MutationObserver;
    if (!Observer) return;
    const observer = new Observer(sync);
    observer.observe(element, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'hidden', 'inert'] });
    return () => observer.disconnect();
  }, []);
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const { currentTarget, target } = event;
    if (enabled(currentTarget).includes(target)) active.current = tabStop(currentTarget, target);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const { currentTarget, target } = event;
    const list = enabled(currentTarget);
    const current = list.indexOf(target as HTMLElement);
    if (current < 0) return;
    // Text and selection controls use these keys for their native value and cursor navigation.
    const nativeControl = list[current]!.matches('input, select, textarea');
    if (nativeControl !== event.altKey) return;
    const rtl = currentTarget.ownerDocument.defaultView?.getComputedStyle?.(currentTarget)?.direction === 'rtl';
    event.preventDefault();
    list[destination(event.key, current, list.length, rtl)]!.focus();
  };
  return { row, onFocus, onKeyDown };
}
