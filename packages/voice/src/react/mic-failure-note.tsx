import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from "react";

const SHOWN_MS = 10_000;
const GAP = 8;

/**
 * Shows why a hold failed, above the composer, until the next hold, a press on it, or ten seconds.
 * The button itself looks idle again after a failure. Assistive tech hears the reason from the
 * button's status text, so this copy is hidden from it.
 */
export function MicFailureNote({ reason, anchorRef, findTextarea }: {
  reason: string | undefined;
  anchorRef: RefObject<HTMLElement | null>;
  /** The composer's text box, which the note must not cover. */
  findTextarea: (target: { anchor: HTMLElement | null }) => HTMLElement | null;
}): ReactElement | null {
  const [dismissed, setDismissed] = useState(false);
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    setDismissed(false);
    if (reason === undefined) return undefined;
    const timer = setTimeout(() => setDismissed(true), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [reason]);

  const shown = reason !== undefined && !dismissed;
  // Before paint, so the note never flashes at its unplaced position.
  useLayoutEffect(() => {
    if (!shown || ref.current === null || anchorRef.current === null) return;
    placeAbove(ref.current, anchorRef.current, findTextarea({ anchor: anchorRef.current }));
  }, [shown, reason, anchorRef, findTextarea]);
  if (!shown) return null;
  return (
    <span ref={ref} className="jini-push-to-talk__failure" aria-hidden="true" onClick={() => setDismissed(true)}>
      {reason}
    </span>
  );
}

/** The top layer keeps a composer with hidden overflow from cutting the note off. */
function placeAbove(note: HTMLElement, anchor: HTMLElement, textarea: HTMLElement | null): void {
  note.setAttribute("popover", "manual");
  if (typeof note.showPopover === "function") note.showPopover();
  const button = anchor.getBoundingClientRect();
  const box = note.getBoundingClientRect();
  const page = note.ownerDocument.documentElement;
  const left = Math.min(button.left, page.clientWidth - box.width - GAP);
  const top = Math.min(button.top, textarea?.getBoundingClientRect().top ?? button.top);
  const above = top - box.height - GAP;
  note.style.left = `${Math.max(GAP, left)}px`;
  note.style.top = `${above < GAP ? button.bottom + GAP : above}px`;
}
