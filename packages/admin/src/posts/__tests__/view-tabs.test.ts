import { describe, expect, it } from "vitest";
import { VIEW_TABS } from "../view-tabs.js";

describe("post editor view tabs", () => {
  it("offers exactly the Editor and Preview views, in order, with distinct agent handles", () => {
    expect(VIEW_TABS.map((view) => view.key)).toEqual(["edit", "preview"]);
    expect(VIEW_TABS.map((view) => view.label)).toEqual(["Editor", "Preview"]);
    expect(new Set(VIEW_TABS.map((view) => view.handle)).size).toBe(VIEW_TABS.length);
  });

  it("keys each tab's id on its view key so the tablist keyboard helpers address the same view", () => {
    for (const tab of VIEW_TABS) expect(tab.id).toBe(tab.key);
    expect(VIEW_TABS.map((tab) => tab.handle)).toEqual(["post-view-edit", "post-view-preview"]);
  });
});
