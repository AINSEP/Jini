import { describe, expect, it } from "vitest";
import { htmlAttributesToRows, rowsToHtmlAttributes, isDroppedAttributeRow } from "../media-content-rules.js";
import { realEmbedPolicy } from "../../../../media/__tests__/fakes/embed-policy.js";

describe("HTML attribute rows", () => {
  it("round-trips rows -> string -> rows, including quotes and a boolean attribute", () => {
    const rows = [
      { name: "data-kui", value: "carousel target:'img'" },
      { name: "aria-label", value: 'Say "hi"' },
      { name: "data-both", value: `it's "x"` },
      { name: "hidden", value: "" },
    ];
    const text = rowsToHtmlAttributes({ rows });
    expect(text).toBe(`data-kui="carousel target:'img'" aria-label='Say "hi"' data-both="it's &quot;x&quot;" hidden`);
    expect(htmlAttributesToRows({ text })).toEqual(rows);
  });

  it("parses the contract's stored string and every quoting style", () => {
    expect(htmlAttributesToRows({ text: 'data-kui="scroll-snap-x" aria-label="Selected media"' })).toEqual([
      { name: "data-kui", value: "scroll-snap-x" },
      { name: "aria-label", value: "Selected media" },
    ]);
    expect(htmlAttributesToRows({ text: "id='hero' class=wide" })).toEqual([{ name: "id", value: "hero" }, { name: "class", value: "wide" }]);
    expect(htmlAttributesToRows({ text: undefined })).toEqual([]);
    expect(htmlAttributesToRows({ text: "   " })).toEqual([]);
  });

  it("keeps an unparseable fragment as a row instead of losing what was typed", () => {
    expect(htmlAttributesToRows({ text: 'data-a="1" " data-b=2' })).toEqual([
      { name: "data-a", value: "1" }, { name: '"', value: "" }, { name: "data-b", value: "2" },
    ]);
    expect(htmlAttributesToRows({ text: 'data-a="1" "' })).toEqual([{ name: "data-a", value: "1" }, { name: '"', value: "" }]);
  });

  it("skips nameless rows when serializing (a half-typed row saves nothing)", () => {
    expect(rowsToHtmlAttributes({ rows: [{ name: "  ", value: "x" }, { name: " data-x ", value: "1" }] })).toBe('data-x="1"');
    expect(rowsToHtmlAttributes({ rows: [] })).toBe("");
  });

  it("flags rows the renderer will drop, reusing the media attribute allowlist", () => {
    expect(isDroppedAttributeRow({ row: { name: "onclick", value: "alert(1)" }, policy: realEmbedPolicy })).toBe(true);
    expect(isDroppedAttributeRow({ row: { name: "data-kui", value: "fade" }, policy: realEmbedPolicy })).toBe(false);
    expect(isDroppedAttributeRow({ row: { name: "", value: "anything" }, policy: realEmbedPolicy })).toBe(false);
  });
});
