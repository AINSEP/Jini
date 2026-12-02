import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AppearanceConfig } from "../../../core/settings-tabs.js";
import { createAdminAccentPainter } from "../../../shell/lib/paint-admin-accent.js";
import { bindAdminAppearance } from "../appearance.js";

const DEFAULT_APPEARANCE: AppearanceConfig = { theme: "light", accentColor: "#2563eb" };
const state = {
  themeId: "classic",
  version: 0,
  data: undefined as { appearance: AppearanceConfig; readPreviewVersion: number } | undefined,
};
let useAdminAppearance: ReturnType<typeof bindAdminAppearance>["useAdminAppearance"];
let useSettingsAppearance: ReturnType<typeof bindAdminAppearance>["useSettingsAppearance"];
const port = {
  loadAppearance: async () => DEFAULT_APPEARANCE,
  subscribeToSettingsRefresh: () => () => {},
};
afterEach(cleanup);
beforeEach(() => {
  state.themeId = "classic"; state.version = 0; state.data = undefined;
  ({ useAdminAppearance, useSettingsAppearance } = bindAdminAppearance({
    hooks: {
      useThemeStateHook: () => ({ themeId: state.themeId }),
      useAppearanceSnapshotHook: () => ({ data: state.data }),
      useInvalidateHook: () => () => {},
    },
    deps: {
      namespace: "example.appearance", loadAppearance: port.loadAppearance,
      subscribeToSettingsRefresh: () => () => {},
      advancePreview: () => ++state.version, getRoot: () => document.documentElement,
      paintAccent: createAdminAccentPainter({ readableTextColor: () => "#ffffff" }, {}),
      resolveAccent: ({ appearance, themeId }, _optional = {}) => appearance.accentColors?.[themeId] ?? appearance.accentColor,
    },
  }, {}));
});

it("retains an unloaded theme's paint, clears on a switch without a draft, and restores a switched draft", () => {
  const root = document.createElement("main");
  root.style.setProperty("--jini-theme-light-primary", "#123456");
  const shell = renderHook(() => useAdminAppearance({}, { root, port }));
  expect(root.style.getPropertyValue("--jini-theme-light-primary")).toBe("#123456");
  const preview = renderHook(() => useSettingsAppearance({ ready: true, accentColor: "#e11d48" }, { root }));
  preview.unmount();
  state.themeId = "other";
  shell.rerender();
  expect(root.style.getPropertyValue("--jini-theme-light-primary")).toBe("");
  expect(root.hasAttribute("data-admin-accent")).toBe(false);
  state.themeId = "classic";
  shell.rerender();
  expect(root.style.getPropertyValue("--jini-theme-light-primary")).toBe("#e11d48");
});

it.each([0, 1, 2])("retires drafts only at or below the accepted cutoff %s, across themes", (cutoff) => {
  const root = document.createElement("main");
  const shell = renderHook(() => useAdminAppearance({}, { root, port }));
  const first = renderHook(() => useSettingsAppearance({ ready: true, accentColor: "#e11d48" }, { root }));
  first.unmount();
  state.themeId = "other";
  const second = renderHook(() => useSettingsAppearance({ ready: true, accentColor: "#059669" }, { root }));
  second.unmount();
  state.data = { appearance: { ...DEFAULT_APPEARANCE, accentColor: "#123456", accentColors: { other: "#123456" } }, readPreviewVersion: cutoff };
  act(() => shell.rerender());
  expect(root.style.getPropertyValue("--jini-theme-light-primary")).toBe(cutoff < 2 ? "#059669" : "#123456");
  state.themeId = "classic";
  shell.rerender();
  expect(root.style.getPropertyValue("--jini-theme-dark-primary")).toBe(cutoff < 1 ? "#e11d48" : "#123456");
});

it("accepts a saved accent without drafts and preserves a newer explicit default preview", () => {
  const root = document.createElement("main");
  state.data = { appearance: { ...DEFAULT_APPEARANCE, accentColor: "#123456" }, readPreviewVersion: 0 };
  const shell = renderHook(() => useAdminAppearance({}, { root, port }));
  expect(root.style.getPropertyValue("--jini-theme-light-primary")).toBe("#123456");
  const preview = renderHook(() => useSettingsAppearance({ ready: true, accentColor: undefined }, { root }));
  preview.unmount();
  state.data = { ...state.data };
  shell.rerender();
  expect(root.style.getPropertyValue("--jini-theme-light-primary")).toBe("");
  expect(root.style.getPropertyValue("--jini-theme-dark-primary")).toBe("");
  expect(root.hasAttribute("data-admin-accent")).toBe(false);
});
