/**
 * @file One dock header for the life of the dock. `ChatPane` draws the header inside its own tree,
 * and the dock keys the pane by conversation, so a header handed straight to it was rebuilt, open
 * menus and all, each time a saved transcript arrived. The header renders here instead, into an
 * element that outlives the pane. Each new pane only adopts that element, so the header still sits
 * where the pane's layout and styles expect it.
 */
import { useState, type MouseEventHandler, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Moving an element resets its scroll. Call while still in the page; the result puts the positions back. */
function rememberScroll(root: Element) {
  const kept = [...root.querySelectorAll("*")].filter((element) => element.scrollTop !== 0 || element.scrollLeft !== 0)
    .map((element) => ({ element, top: element.scrollTop, left: element.scrollLeft }));
  return () => {
    for (const { element, top, left } of kept) Object.assign(element, { scrollTop: top, scrollLeft: left });
  };
}

/** The element the header renders into, and the ref that moves it under the mounted pane. */
export function useKeptHeaderElement(_required = {}, _optional = {}) {
  const [kept] = useState(() => {
    const host = document.createElement("div");
    // Neither wrapper makes a box: the header stays a direct layout item of the pane.
    host.style.display = "contents";
    let focused: HTMLElement | null = null;
    let restoreScroll = () => {};
    const adopt = (slot: HTMLElement | null) => {
      if (!slot) {
        // The old pane is still in the document here; once it goes, focus falls to the body.
        const active = document.activeElement;
        focused = active instanceof HTMLElement && host.contains(active) ? active : null;
        restoreScroll = rememberScroll(host);
        return;
      }
      // StrictMode runs this ref twice. Appending again moves a focused field, which blurs it, and the
      // title editor saves on blur.
      if (host.parentNode !== slot) slot.appendChild(host);
      if (document.activeElement === document.body) focused?.focus();
      // After the focus restore, which may scroll to the focused row.
      restoreScroll();
      focused = null;
      restoreScroll = () => {};
    };
    return { host, adopt };
  });
  return kept;
}

export function KeptPaneHeader({ header, children, useNewTabLinks, useKeptHeader = useKeptHeaderElement }: {
  header: ReactNode;
  /** The pane's link guard. The portal's React parent is outside `ChatPane`, so the pane's own never sees the header. */
  useNewTabLinks: () => MouseEventHandler<HTMLElement>;
  /** Renders the keyed pane, which takes `slot` as its `header`. */
  children: (slot: ReactElement) => ReactNode;
  useKeptHeader?: typeof useKeptHeaderElement;
}) {
  const { host, adopt } = useKeptHeader();
  const openLinkInNewTab = useNewTabLinks();
  return <>
    {children(<div ref={adopt} style={{ display: "contents" }} />)}
    {createPortal(<div style={{ display: "contents" }} onClickCapture={openLinkInNewTab}>{header}</div>, host)}
  </>;
}
