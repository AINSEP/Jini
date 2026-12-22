import { expect, it } from "vitest";
import { dockStyles, ruleFor } from "./dock-css.test-helper.js";

it("shows every row action, delete included, where there is no hover", () => {
  const touch = /@media \(hover: none\), \(pointer: coarse\), \(max-width: 640px\) \{([\s\S]*?opacity: 1; \})/.exec(dockStyles)?.[1] ?? "";
  for (const action of ["delete", "rename", "pin"]) expect(touch).toContain(`.jini-conv-item-${action}`);
});

it("writes the list heading and search hint in the readable muted ink, not the faint one", () => {
  expect(ruleFor(".admin-chat-dock .jini-conv-heading")).toContain("var(--jini-chat-muted)");
  expect(ruleFor(".admin-chat-dock .jini-conv-search input::placeholder")).toContain("var(--jini-chat-muted)");
});

it("outlines an unticked box in readable ink in both color schemes", () => {
  expect(ruleFor('.admin-chat-dock .jini-conv-item-check:not([aria-checked="true"])')).toContain("border-color: var(--jini-chat-muted)");
});
