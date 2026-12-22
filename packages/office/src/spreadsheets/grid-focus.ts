/// <reference lib="dom" />

/**
 * Lets typing start a cell edit once the user is in the grid, and stops the grid from taking focus otherwise.
 *
 * Univer's one auto-focus switch does both jobs: while it is off, a single click followed by typing is dropped.
 */
export function followGridFocus({ container, cellEditorId, setAutoFocus }: {
  container: HTMLElement; cellEditorId: string; setAutoFocus: (enabled: boolean) => void;
}) {
  const entered = ({ target }: FocusEvent) => {
    if ((target as Element | null)?.id.endsWith(cellEditorId)) setAutoFocus(true);
  };
  const left = ({ relatedTarget }: FocusEvent) => {
    if (relatedTarget && !container.contains(relatedTarget as Node)) setAutoFocus(false);
  };
  container.addEventListener('focusin', entered);
  container.addEventListener('focusout', left);
  return { dispose: () => {
    container.removeEventListener('focusin', entered);
    container.removeEventListener('focusout', left);
  } };
}
