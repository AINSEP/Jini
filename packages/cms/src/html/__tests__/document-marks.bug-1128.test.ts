import assert from "node:assert/strict";
import { test } from "vitest";
import { renderMarks } from "../document-marks.js";
import { toAllowedHref } from "../../navigation/href.js";

test("BUG J-B03: ignores undeclared marks named like inherited methods", () => {
  assert.equal(renderMarks({ text: "m <x>", marks: [{ type: "toString" }, { type: "bold" }], toAllowedHref }), "<strong>m &lt;x&gt;</strong>");
});
