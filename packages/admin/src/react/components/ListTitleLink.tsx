import type { AnchorHTMLAttributes, KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useAdminKitValues, useInfoTip } from "../kit.js";

/** How many characters of a title a list row shows before the ellipsis. */
export const LIST_TITLE_LIMIT = 20;

/** The row's visible text, and the full title when that text had to be cut. */
function listTitleText({ title, untitled }: { title: string; untitled: string }, _optional = {}): { shown: string; full: string | undefined } {
  const full = title.trim();
  // Code points, so a cut never splits a surrogate pair.
  const characters = Array.from(full);
  if (characters.length <= LIST_TITLE_LIMIT) return { shown: full || untitled, full: undefined };
  return { shown: `${characters.slice(0, LIST_TITLE_LIMIT).join("").trimEnd()}…`, full };
}

/**
 * A list row's title link. A long title is cut, and its full text shows in the shared `InfoTip`
 * bubble on hover or keyboard focus (and stays the link's accessible name). `InfoTip` itself cannot
 * wrap a link: its trigger is its own button.
 */
export function ListTitleLink({ title, untitled, useAdminKitValuesHook = useAdminKitValues, useInfoTipHook = useInfoTip, ...link }: {
  title: string; untitled: string; useAdminKitValuesHook?: typeof useAdminKitValues; useInfoTipHook?: typeof useInfoTip;
} & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const { infoTipBubbleStyle } = useAdminKitValuesHook();
  const tip = useInfoTipHook();
  const { shown, full } = listTitleText({ title, untitled });
  if (full === undefined) return <a {...link}>{shown}</a>;
  const closeOnEscape = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === "Escape") tip.hide();
  };
  return (
    <span ref={tip.iconRef} onMouseEnter={tip.show} onMouseLeave={tip.leave} onFocus={tip.show} onBlur={tip.hide} onKeyDown={closeOnEscape}>
      <a {...link} aria-label={full}>{shown}</a>
      {tip.open
        ? createPortal(
            <span ref={tip.bubbleRef} className={tip.placement === "below" ? "jini-ui-info-tip-bubble jini-ui-info-tip-bubble-below" : "jini-ui-info-tip-bubble"}
              role="presentation" aria-hidden="true" style={infoTipBubbleStyle(tip.coords)}>
              {full}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}
