// Adapted from the Tiptap UI Components Toolbar and ToolbarGroup at 799929b.
// See TIPTAP-UI-LICENSE.
import { forwardRef, type HTMLAttributes, type KeyboardEvent } from 'react';

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  if (!(event.target instanceof HTMLButtonElement) || event.target.closest('[data-menu-panel]')) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled]):not([data-menu-panel] button)'));
  const at = buttons.indexOf(event.target);
  if (at < 0) return;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (at + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
  event.preventDefault();
  buttons[next]?.focus();
}

export const Toolbar = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { variant?: 'floating' | 'fixed' }>(
  ({ variant = 'fixed', ...props }, ref) => <div ref={ref} role="toolbar" aria-label="Formatting" data-variant={variant}
    className="tiptap-toolbar" onKeyDown={navigate} {...props} />,
);

export const ToolbarGroup = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  (props, ref) => <div ref={ref} role="group" className="tiptap-toolbar-group" {...props} />,
);
