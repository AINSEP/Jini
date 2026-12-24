import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

const controls = 'input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)';

/** A side panel keeps the keyboard behaviour of the dialog it replaced: focus moves in, Escape closes, focus goes back. */
export function useSidePanel(onClose: () => void, closeDisabled = false) {
  const panel = useRef<HTMLElement>(null);
  // Read while rendering: an autofocused field takes focus before any effect runs.
  const [opener] = useState(() => typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null);
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const page = element.ownerDocument;
    if (!element.contains(page.activeElement)) element.querySelector<HTMLElement>(controls)?.focus();
    return () => {
      // Only when closing left focus nowhere: a click elsewhere keeps it.
      if (page.activeElement === page.body && opener?.isConnected) opener.focus();
    };
  }, [opener]);
  return {
    ref: panel,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      if (!closeDisabled) onClose();
    },
  };
}
