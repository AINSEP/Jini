import { describe, expect, it } from "vitest";
import { extractPostPlainText } from "../search.js";

const bodyJson = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Bold" }, { type: "text", text: "er  words" }] },
    { type: "paragraph", content: [{ type: "text", text: "Next" }] },
  ],
};

describe("extractPostPlainText options", () => {
  it("separates containers and collapses whitespace by default", () => {
    expect(extractPostPlainText({ bodyJson })).toBe("Bolder words Next");
  });

  it("separates every text node when asked", () => {
    expect(extractPostPlainText({ bodyJson }, { spacing: "node" })).toBe("Bold er  words Next");
  });

  it("caps the result at maxChars", () => {
    expect(extractPostPlainText({ bodyJson }, { maxChars: 6 })).toBe("Bolder");
    expect(extractPostPlainText({ bodyJson }, { spacing: "node", maxChars: 6 })).toBe("Bold e");
  });
});
