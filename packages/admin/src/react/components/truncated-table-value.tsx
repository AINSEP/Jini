import { useState } from "react";

/** Reveal the text in the cell so it stays readable inside the scroll region. */
export function TruncatedTableValue({ value }: { value: string }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const expanded = hovered || focused;
  return (
    <span
      tabIndex={0}
      translate="no"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        display: "block",
        inlineSize: "clamp(10rem, 17vw, 19rem)",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: expanded ? "normal" : "nowrap",
        overflowWrap: expanded ? "anywhere" : "normal",
        wordBreak: "normal",
        direction: "ltr",
        textAlign: "start",
      }}
    >
      {value}
    </span>
  );
}
