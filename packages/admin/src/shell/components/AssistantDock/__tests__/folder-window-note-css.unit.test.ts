import { describe, expect, it } from "vitest";
import { ruleFor } from "./dock-css.test-helper.js";

/**
 * Owner bug 11-01 (ui-look-4): the browser tab's folder-window note now rides the composer's leading
 * zone above the input. That zone pads and draws its own seam, so the note adds neither (a second
 * rule and 16px of padding made a one-line status two lines tall at dock width).
 */

describe("folder window note", () => {
  it("is a compact status line with no padding or seam of its own", () => {
    const note = ruleFor(".admin-chat-dock .jini-folder-drop-notice.jini-folder-window-note");
    expect(note).toContain("padding: 0;");
    expect(note).toContain("border-block-end: 0;");
    expect(note).toContain("color: var(--jini-chat-muted);");
  });
});
