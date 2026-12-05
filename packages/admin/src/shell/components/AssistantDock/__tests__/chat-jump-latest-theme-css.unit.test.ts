import { describe, expect, it } from "vitest";
import { dockStyles, paneStyles, ruleFor } from "./dock-css.test-helper.js";

/**
 * Owner bug 11-01 (ui-look-4): the dock's "Jump to latest" button stayed white (#fff) on the dark
 * dock — the host override hard-coded its colours. It must paint from the chat theme tokens like
 * every other dock control, so light, dark and each admin theme follow.
 */

describe("chat Jump to latest button colours", () => {
  it("paints from the chat theme tokens, never a fixed colour", () => {
    const button = ruleFor(".jini-message-list__jump-btn", { css: paneStyles });
    expect(button).toContain("background: var(--jini-chat-panel);");
    expect(button).toContain("color: var(--jini-chat-muted);");
    const pane = ruleFor(".admin-chat-dock .jini-chat-pane");
    expect(pane).toContain("--jini-chat-panel: var(--jini-theme-chat-panel, var(--jini-bg-panel));");
    expect(pane).toContain("--jini-chat-muted: var(--jini-theme-chat-muted, var(--jini-text-muted));");
    expect(ruleFor(".admin-chat-dock .jini-message-list__jump-btn")).toBe("");
    expect(button).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|white/i);
  });

  // Owner 2026-11-13: 40px like the site chat's arrow, a comfortable phone tap target (was 32px).
  it("is a 40px round target", () => {
    const button = ruleFor(".jini-message-list__jump-btn", { css: paneStyles });
    expect(button).toContain("width: 40px;");
    expect(button).toContain("height: 40px;");
  });
});

/**
 * Bug 11-01 (ui-fix-4/6): floating inside the transcript's scrollport, the icon button covered the
 * expand chevron of whichever tool row sat at the bottom edge (dock and 375px). In the dock it is
 * placed against `.jini-chat-pane__body` instead (absolute escapes the list's overflow clip) and
 * centred on the seam between transcript and composer: half over the composer's empty top padding,
 * so at most 16px of the transcript's bottom edge is under it. Its z-index must beat the controls'
 * flex-item z-index 4, or the composer paints over its lower half.
 */
describe("dock Jump to latest placement", () => {
  it("straddles the composer's top edge instead of floating over the last transcript row", () => {
    const jump = ruleFor(".admin-chat-dock .jini-chat-pane .jini-message-list__jump");
    const baseline = ruleFor(".jini-chat-pane__body .jini-message-list__jump", { css: paneStyles });
    expect(baseline).toContain("position: absolute;");
    expect(baseline).toContain("z-index: 5;");
    expect(jump).not.toMatch(/position:|z-index:/);
    // Controls' measured content height + their 14px bottom padding = the seam; minus half the 40px button.
    expect(jump).toContain("inset-block-end: calc(var(--jini-chat-controls-height, 240px) + 14px - 20px);");
  });

  it("leaves the right edge at every width while a message is queued, so it never covers Cancel", () => {
    // Cancel sits at the bubble's right edge, right where the button floats (seen at 390 px).
    const selector = ".admin-chat-dock .jini-chat-pane:has(.jini-message-user--queued) .jini-message-list__jump";
    const rule = ruleFor(selector);
    expect(rule).toContain("inset-inline-start: calc(var(--jini-space-6) + var(--jini-space-1) / 2);");
    expect(rule).toContain("inset-inline-end: auto;");
    const at = dockStyles.indexOf(selector);
    expect(dockStyles.lastIndexOf("@media", at)).toBeLessThan(dockStyles.lastIndexOf("}\n", at));
  });
});
