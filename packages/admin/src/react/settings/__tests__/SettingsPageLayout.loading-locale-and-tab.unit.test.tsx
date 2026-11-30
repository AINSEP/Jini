import { cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { SettingsAboutPanel, SettingsPageLayout, type SettingsPageLayoutProps } from "../SettingsPageLayout.js";
import type { I18nProviderProps, SettingsDialogShellProps } from "../../kit.js";

const previousLanguage = document.documentElement.lang;
afterEach(() => { cleanup(); document.documentElement.lang = previousLanguage; });

test("loading gates the entire tab tree and the nested provider leaves document locale alone", () => {
  document.documentElement.lang = "fr";
  const useSettingsLocaleSyncHook = vi.fn();
  const I18nProvider = vi.fn(({ initialLocale, syncDocumentAttributes, children }: I18nProviderProps) => {
    if (syncDocumentAttributes !== false) document.documentElement.lang = initialLocale ?? "en";
    return <>{children}</>;
  });
  const SettingsDialogShell = vi.fn(({ tabs, chromeExtra }: SettingsDialogShellProps) => <div>{tabs.map(tab => <span key={tab.id}>{tab.label}</span>)}{chromeExtra}</div>);
  const tabs: SettingsPageLayoutProps["tabs"] = {
    execution: { label: "Execution", panel: null }, instructions: { label: "Instructions", panel: null }, notifications: { label: "Notifications", panel: null },
    privacy: { label: "Privacy", panel: null }, language: { label: "Language", panel: null }, interface: { label: "Interface", panel: null },
    memory: { label: "Memory", panel: null }, workspace: { label: "Workspace", panel: null }, about: { label: "About", panel: null },
  };
  const props: SettingsPageLayoutProps = {
    loading: true, locale: null, loadError: null, save: { status: "idle" }, tabId: "unknown", tabs,
    kit: { I18nProvider, SettingsDialogShell }, themeBoundary: { "data-theme": "light" }, rootRef: null, rootDataAttributes: {},
    dictionaries: {}, fallbackLocale: "en", useSettingsLocaleSyncHook, onTabChange: vi.fn(), copy: { t: key => key },
  };
  const view = render(<SettingsPageLayout {...props} />);
  expect(view.getByText("Loading settings…")).toBeTruthy();
  expect(SettingsDialogShell).not.toHaveBeenCalled();
  expect(I18nProvider).not.toHaveBeenCalled();
  expect(useSettingsLocaleSyncHook).not.toHaveBeenCalled();
  view.rerender(<SettingsPageLayout {...props} loading={false} loadError="offline" save={{ status: "saved" }} />);
  expect(document.documentElement.lang).toBe("fr");
  expect(useSettingsLocaleSyncHook).toHaveBeenLastCalledWith({ locale: "en" });
  expect(view.getByRole("alert").textContent).toBe("Could not load saved settings (offline). Showing defaults — edits will still save.");
  expect(view.getByRole("status").textContent).toBe("Saved");
  const shellProps = SettingsDialogShell.mock.calls[0]?.[0];
  expect(shellProps?.tabs.map(tab => tab.id)).toEqual(["execution", "instructions", "notifications", "privacy", "language", "interface", "memory", "workspace", "about"]);
  expect(shellProps).not.toHaveProperty("activeTabId");
  expect(shellProps).toMatchObject({ presentation: "inline", fullscreenEnabled: false });
  expect(shellProps).not.toHaveProperty("onClose");
  view.rerender(<SettingsPageLayout {...props} loading={false} locale="es" tabId="privacy" />);
  expect(useSettingsLocaleSyncHook).toHaveBeenLastCalledWith({ locale: "es" });
  expect(SettingsDialogShell.mock.lastCall?.[0].activeTabId).toBe("privacy");
});

test("shows version and host hint without exposing any update controls", () => {
  const view = render(<SettingsAboutPanel versionLabel="Host 9.17.2 · Engine 3.4.1" hint="Managed by the site operator." t={key => key === "Version" ? "Versión" : key} />);
  expect(view.getByText("Versión")).toBeVisible();
  expect(view.getByText("Host 9.17.2 · Engine 3.4.1")).toBeVisible();
  expect(view.getByText("Managed by the site operator.")).toBeVisible();
  expect(view.queryByRole("button")).toBeNull();
  expect(view.queryByRole("link")).toBeNull();
});

function interactiveLayoutProps(required: { tabId: SettingsPageLayoutProps["tabId"] }): SettingsPageLayoutProps {
  const tabs: SettingsPageLayoutProps["tabs"] = {
    execution: { label: "Execution", panel: <p>Execution preferences</p> },
    instructions: { label: "Instructions", panel: null }, notifications: { label: "Notifications", panel: null },
    privacy: { label: "Privacy", panel: <p>Privacy preferences</p> },
    language: { label: "Language", panel: null }, interface: { label: "Interface", panel: null },
    memory: { label: "Memory", panel: null }, workspace: { label: "Workspace", panel: null },
    about: { label: "About", panel: null },
  };
  return {
    loading: false, locale: "es", loadError: null, save: { status: "idle" }, tabId: required.tabId, tabs,
    kit: {
      I18nProvider: ({ children }) => <>{children}</>,
      SettingsDialogShell: ({ tabs, activeTabId, onActiveTabIdChange, chromeExtra }) => <>
        <nav>{tabs.map(tab => <button key={tab.id} onClick={() => onActiveTabIdChange?.(tab.id)}>
          {tab.icon}{tab.label}
        </button>)}</nav>
        {tabs.find(tab => tab.id === (activeTabId ?? tabs[0]?.id))?.panel}{chromeExtra}
      </>,
    },
    themeBoundary: { "data-theme": "night", "data-color-scheme": "dark" }, rootRef: createRef<HTMLDivElement>(),
    rootDataAttributes: { "data-settings-owner": "host", "data-revision": 3 },
    dictionaries: {}, fallbackLocale: "en", useSettingsLocaleSyncHook: vi.fn(), onTabChange: vi.fn(),
    copy: { t: key => `translated:${key}` },
  };
}

test("routes tab clicks to the host while retaining theme, root attributes and each tab icon", () => {
  const props = interactiveLayoutProps({ tabId: null });
  const view = render(<SettingsPageLayout {...props} />);
  expect(view.getByText("Execution preferences")).toBeVisible();
  expect(view.queryByRole("alert")).toBeNull();
  const root = view.container.querySelector(".settings-page");
  expect(props.rootRef).toEqual({ current: root });
  expect(root).toHaveAttribute("data-theme", "night");
  expect(root).toHaveAttribute("data-color-scheme", "dark");
  expect(root).toHaveAttribute("data-settings-owner", "host");
  expect(root).toHaveAttribute("data-revision", "3");
  const buttons = view.getAllByRole("button");
  expect(buttons.map(button => button.textContent)).toEqual([
    "Execution", "Instructions", "Notifications", "Privacy", "Language", "Interface", "Memory", "Workspace", "About",
  ]);
  for (const button of buttons) {
    expect(button.querySelector("svg")).toHaveAttribute("viewBox", "0 0 18 18");
    fireEvent.click(button);
  }
  expect(vi.mocked(props.onTabChange).mock.calls).toEqual([
    [{ tabId: "execution" }, {}], [{ tabId: "instructions" }, {}], [{ tabId: "notifications" }, {}],
    [{ tabId: "privacy" }, {}], [{ tabId: "language" }, {}], [{ tabId: "interface" }, {}],
    [{ tabId: "memory" }, {}], [{ tabId: "workspace" }, {}], [{ tabId: "about" }, {}],
  ]);
  view.rerender(<SettingsPageLayout {...props} tabId="privacy" />);
  expect(view.getByText("Privacy preferences")).toBeVisible();
  expect(view.queryByText("Execution preferences")).toBeNull();
  expect(props.useSettingsLocaleSyncHook).toHaveBeenLastCalledWith({ locale: "es" });
});

test.each([
  { save: { status: "idle" } as const, role: "status", text: "translated:", className: "is-idle" },
  { save: { status: "saving" } as const, role: "status", text: "translated:Saving…", className: "is-saving" },
  { save: { status: "error", message: "Changes could not be saved (offline)" } as const,
    role: "alert", text: "translated:Changes could not be saved (offline)", className: "is-error" },
])("announces the $save.status save state through translated shell chrome", ({ save, role, text, className }) => {
  const props = interactiveLayoutProps({ tabId: "execution" });
  const view = render(<SettingsPageLayout {...props} save={save} />);
  expect(view.getByRole(role)).toHaveTextContent(text);
  expect(view.getByRole(role)).toHaveClass(className);
  expect(view.queryByRole(role === "alert" ? "status" : "alert")).toBeNull();
  expect(view.getByText("Execution preferences")).toBeVisible();
});
