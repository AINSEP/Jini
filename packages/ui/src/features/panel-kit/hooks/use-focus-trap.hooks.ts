import { useEffect, type RefObject } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "area[href]",
  "summary:first-of-type",
  "iframe",
  "audio[controls]",
  "video[controls]",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  "[tabindex]",
].join(",");

// aria-modal tells assistive technology that the background is unavailable; without a trap,
// Tab can still escape to those controls. Share this stack across unrelated components so only
// the innermost active dialog traps focus, and the outer dialog resumes when it closes.
const activeTraps = new WeakMap<Document, HTMLElement[]>();

function isAvailableForFocus(element: HTMLElement): boolean {
  if (element.matches(":disabled") || element.closest("[hidden], [inert]")) return false;
  // The iframe's window owns computed styles for elements in its document.
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const visibility = view.getComputedStyle(element).visibility;
  if (visibility === "hidden" || visibility === "collapse") return false;
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    if (view.getComputedStyle(ancestor).display === "none") return false;
  }
  return true;
}

function isTabbable(element: HTMLElement): boolean {
  // An explicit negative tabindex overrides even a native control's default tab stop.
  if (element.hasAttribute("tabindex") && element.tabIndex < 0) return false;
  return isAvailableForFocus(element);
}

function tabOrder(element: HTMLElement): number {
  return element.tabIndex > 0 ? element.tabIndex : Number.MAX_SAFE_INTEGER;
}

function redirectTarget(container: HTMLElement, shiftKey: boolean): HTMLElement | null {
  const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(isTabbable)
    .sort((left, right) => tabOrder(left) - tabOrder(right));
  if (focusable.length === 0) return null;
  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  const active = container.ownerDocument.activeElement;
  // A programmatically focused dialog root needs the same entry point as outside focus.
  if (active === container || !container.contains(active)) return shiftKey ? last : first;
  if (shiftKey && active === first) return last;
  if (!shiftKey && active === last) return first;
  return null;
}

/** Capture nearby tab stops before the opener can be removed by the dialog's action. */
function focusNeighbours(opener: HTMLElement, container: HTMLElement): HTMLElement[] {
  const parentTrap = activeTraps.get(container.ownerDocument)?.at(-2);
  const scope = parentTrap ?? container.ownerDocument;
  const candidates = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE));
  const following = (element: HTMLElement) => opener.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING;
  const nearby = candidates.filter(element => element !== opener && !container.contains(element));
  return [...nearby.filter(following), ...nearby.filter(element => !following(element)).reverse()];
}

function restoreFocus(opener: HTMLElement, neighbours: HTMLElement[]): void {
  if (opener.isConnected && isAvailableForFocus(opener)) {
    opener.focus();
    if (opener.ownerDocument.activeElement === opener) return;
  }
  neighbours.find(element => element.isConnected && isTabbable(element))?.focus();
}

/**
 * Trap Tab/Shift+Tab in the most recently activated container; outer traps resume on cleanup, and
 * focus goes back to whatever held it when the trap activated (the dialog's opener).
 */
export function useFocusTrap({ containerRef }: { containerRef: RefObject<HTMLElement | null> }, { active = true }: { active?: boolean | undefined } = {}): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!active || !container) return undefined;
    return activateTrap(container);
  }, [containerRef, active]);
}


function activateTrap(container: HTMLElement): () => void {
  const document = container.ownerDocument;
  const traps = activeTraps.get(document) ?? [];
  activeTraps.set(document, traps);
  traps.push(container);

  // Captured before anything inside the dialog takes focus, so keyboard users land back on the
  // control they opened it from instead of at the top of the page. An element already inside the
  // container (an autoFocus child committed first) is not the opener, so nothing is restored then.
  const previous = document.activeElement;
  const HTMLElement = document.defaultView?.HTMLElement;
  const opener = HTMLElement && previous instanceof HTMLElement && !container.contains(previous) && previous !== document.body ? previous : null;
  const neighbours = opener ? focusNeighbours(opener, container) : [];

  function onKeyDown(event: KeyboardEvent) {
    // A focused widget can claim Tab before it reaches the document-level trap.
    if (event.defaultPrevented || event.key !== "Tab" || traps.at(-1) !== container) return;
    const target = redirectTarget(container, event.shiftKey);
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  document.addEventListener("keydown", onKeyDown);
  return () => {
    document.removeEventListener("keydown", onKeyDown);
    const wasTop = traps.at(-1) === container;
    traps.splice(traps.lastIndexOf(container), 1);
    // Removing an outer trap must not move focus away from a still-open inner dialog.
    if (wasTop && opener) restoreFocus(opener, neighbours);
  };
}
