// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buildAgentListHandles } from "@jini-ai/core/agent-handles";
import { renderWithAdminKit } from "../../../react/__tests__/render-with-admin-kit.js";
import { AdminKitProvider } from "../../../react/kit.js";
import { fakeAdminKit } from "../../../react/testing-kit.js";
import { AgentPlugins, bindAgentPlugins, type AgentPluginsProps, type AgentPluginsController } from "../AgentPlugins.js";
import { createAgentPluginsBinding, type AgentPluginsBinding } from "../agent-plugins-binding.js";
import { AgentPluginsOverlays } from "../AgentPluginsOverlays.js";
import { agentPluginsTabs } from "../AgentPluginsTabs.js";
import { PluginRulesProvider, usePluginRules } from "../rules-context.js";
import { AgentPluginDisableConfirmDialog } from "../AgentPluginDisableConfirmDialog.js";
import { AddAgentPluginPanel } from "../AddAgentPluginPanel.js";
import { AgentPluginRow } from "../AgentPluginRow.js";
import { AgentPluginManageButton } from "../AgentPluginManageButton.js";
import { useAgentPluginConfirmation } from "../AgentPlugins.hooks.js";
import { useAgentPluginInstall } from "../hooks/use-agent-plugin-install.hooks.js";
import { useAgentPluginTab } from "../hooks/use-agent-plugin-tab.hooks.js";
import { useAgentPluginSurfaces } from "../hooks/use-agent-plugin-surfaces.hooks.js";
import { useAgentPluginDetailsView } from "../hooks/use-agent-plugin-details-modal.hooks.js";
import type { AgentPluginSurfacesPort, AgentPluginSurfaceSummary } from "../hooks/agent-plugin-surfaces-port.hooks.js";
import { AgentPluginUpdateSlot } from "../AgentPluginUpdateControl.js";
import { makeRules } from "./plugin-rules-fixture.js";

afterEach(cleanup);

const rules = makeRules();
const kit: AgentPluginsProps["kit"] = {
  PluginRulesProvider, AgentPluginDisableConfirmDialog, AddAgentPluginPanel,
  AgentPluginRow, AgentPluginManageButton, AgentPluginUpdateSlot,
  AgentPluginDetailsModal: () => null,
};
const plugin: NonNullable<AgentPluginsController["agentPlugins"]>[number] = {
  pluginId: "example", enabled: true, origin: "operator-installed", archiveDigest: "digest",
  version: null, description: null,
  keywords: [], skills: [], mcpServerIds: [],
};
const controller: AgentPluginsController = {
  agentPlugins: [plugin], error: null, toggleError: null, togglingIds: new Set(),
  onToggleEnabled: vi.fn(async () => {}), onInstalled: vi.fn(), expandedIds: new Set(),
  onToggleExpanded: vi.fn(), inspectedPlugin: null, inspectPlugin: vi.fn(), closeInspector: vi.fn(),
  t: (key) => key, locale: "en",
};
const props: AgentPluginsProps = {
  kit, hooks: {} as AgentPluginsProps["hooks"],
  deps: {
    pluginRules: rules, agentPluginDisplayName: rules.agentPluginDisplayName,
    updatableAgentPluginDigest: rules.updatableAgentPluginDigest,
    translateAdminNavLabel: ({ key }) => key,
    uninstallNote: "Uninstall note", downloadedNote: "Downloaded note", marketplaceNote: "Marketplace note",
  } as AgentPluginsProps["deps"],
};

it("bindAgentPlugins selects the supplied rules provider and preserves the rules instance", () => {
  const HostProvider: typeof PluginRulesProvider = ({ children }) => <>{children}</>;
  const Bound = bindAgentPlugins({ ...props, kit: { ...kit, PluginRulesProvider: HostProvider } });
  const output = AgentPlugins(Bound({}).props);
  expect(output.type).toBe(HostProvider);
  expect(output.props.rules).toBe(rules);
});

it("threads row, manage and update slots through the single plugin list", () => {
  const Row: typeof AgentPluginRow = ({ manage, update, agentHandleBase }) => (
    <li data-testid="host-row" data-handle={agentHandleBase}>
      {usePluginRules() === rules ? "shared rules" : "wrong rules"}{manage}{update}
    </li>
  );
  const Manage: typeof AgentPluginManageButton = () => <span>host manage</span>;
  const Update: typeof AgentPluginUpdateSlot = ({ expectedOldDigest }) => <span>host update {expectedOldDigest}</span>;
  const tabs = agentPluginsTabs({
    props: { ...props, kit: { ...kit, AgentPluginRow: Row, AgentPluginManageButton: Manage, AgentPluginUpdateSlot: Update } },
    controller, uninstallNoteId: "uninstall-note", agentPluginInstallPort: props.deps.agentPluginInstallPort,
    installController: {} as Parameters<typeof AddAgentPluginPanel>[0]["controller"],
    onRequestToggleEnabled: vi.fn(), onRequestRemove: vi.fn(),
  });
  expect(tabs.map(tab => tab.id)).toEqual(["installed", "add", "marketplace"]);
  const view = renderWithAdminKit(
    <PluginRulesProvider rules={rules}>
      {tabs.find((item) => item.id === "installed")!.panel}
    </PluginRulesProvider>,
  );
  expect(view.getByTestId("host-row").textContent).toBe("shared ruleshost managehost update digest");
  expect(view.getByTestId("host-row").getAttribute("data-handle")).toBe(buildAgentListHandles({ prefix: "agent-plugin-row", ids: [plugin.pluginId] })[0]);
});

it("uses the injected add panel in the add tab", () => {
  const Add: typeof AddAgentPluginPanel = () => <span>host add</span>;
  const tabs = agentPluginsTabs({
    props: { ...props, kit: { ...kit, AddAgentPluginPanel: Add } }, controller,
    installController: {} as Parameters<typeof AddAgentPluginPanel>[0]["controller"],
    uninstallNoteId: "note", agentPluginInstallPort: props.deps.agentPluginInstallPort,
    onRequestToggleEnabled: vi.fn(), onRequestRemove: vi.fn(),
  });
  expect(renderWithAdminKit(<>{tabs.find((tab) => tab.id === "add")!.panel}</>).getByText("host add")).toBeTruthy();
  expect(tabs.find((tab) => tab.id === "add")!.navHint).toBeUndefined();
  expect(tabs.find((tab) => tab.id === "marketplace")!.navHint).toBe("Soon");
});

it("uses the injected disable dialog and clears confirmation before toggling", () => {
  const events: [string, unknown][] = [];
  const Dialog: typeof AgentPluginDisableConfirmDialog = ({ onConfirm, variant }) => <button onClick={onConfirm}>{variant}</button>;
  const view = renderWithAdminKit(AgentPluginsOverlays({
    props: { ...props, kit: { ...kit, AgentPluginDisableConfirmDialog: Dialog } },
    controller: { ...controller, onToggleEnabled: async row => { events.push(["toggle", row.pluginId]); } },
    pendingDisable: { pluginId: plugin.pluginId, variant: "remove" }, pendingDisablePlugin: plugin,
    setPendingDisable: next => { events.push(["clear", next]); },
  }));
  view.getByRole("button", { name: "remove" }).click();
  expect(events).toEqual([["clear", null], ["toggle", "example"]]);
});

const updatePort: AgentPluginsProps["deps"]["agentPluginInstallPort"] = {
  sha256: async () => { throw new Error("unexpected digest"); },
  installZip: async () => { throw new Error("unexpected upload"); },
};

function screenProps(overrides: Partial<AgentPluginsController> = {}): AgentPluginsProps {
  class FolderZipError extends Error { readonly reason = "unreadable" as const; }
  return {
    ...props,
    hooks: {
      useAgentPluginTabHook: useAgentPluginTab,
      useAgentPluginInstallHook: useAgentPluginInstall,
      useAgentPluginConfirmationHook: useAgentPluginConfirmation,
      useAgentPluginUpdateHook: () => { throw new Error("unexpected update hook"); },
      useAgentPluginsHook: () => ({ ...controller, ...overrides }),
      useAdminThemeBoundaryHook: () => ({ "data-theme": "midnight" }),
      useDetails: () => { throw new Error("unexpected file read"); },
      useAgentPluginMemoryHook: () => { throw new Error("unexpected memory read"); },
      useAgentPluginDetailsViewHook: useAgentPluginDetailsView,
      useAgentPluginSurfacesHook: useAgentPluginSurfaces,
    },
    deps: {
      ...props.deps,
      productName: "Acme",
      isApiError: (_error): _error is never => false,
      agentPluginInstallPort: updatePort,
      defaultAgentPluginSurfacesPort: {
        list: async () => ({ surfaces: [] }),
        bootstrap: async () => { throw new Error("unexpected surface bootstrap"); },
        action: async () => { throw new Error("unexpected surface action"); },
      },
      dictionaries: {},
      folderZip: { FOLDER_EMPTY: "Empty", FOLDER_UNREADABLE: "Unreadable", FolderZipError, zipFolderFiles: async () => { throw new Error("unexpected zip"); } },
    },
  };
}

it("keeps loading, list failure, toggle failure and empty results distinct", () => {
  const base = screenProps();
  const renderState = (overrides: Partial<AgentPluginsController>) =>
    <AgentPlugins {...base} hooks={{ ...base.hooks, useAgentPluginsHook: () => ({ ...controller, ...overrides }) }} />;
  renderWithAdminKit(renderState({ agentPlugins: null }));
  expect(screen.getByRole("status")).toHaveTextContent("Loading Agent Plugins…");
  expect(screen.queryByRole("list")).toBeNull();

  // Use one renderWithAdminKit per state because that helper wraps the initial element in a provider.
  cleanup();
  renderWithAdminKit(renderState({ agentPlugins: null, error: "List service offline" }));
  expect(screen.getByRole("status")).toHaveTextContent("List service offline");
  expect(screen.queryByText("Loading Agent Plugins…")).toBeNull();
  cleanup();
  renderWithAdminKit(renderState({ agentPlugins: [], toggleError: "Toggle refused" }));
  expect(screen.getByRole("status")).toHaveTextContent("No Agent Plugins are installed in this workspace.");
  expect(screen.getByRole("alert")).toHaveTextContent("Toggle refused");
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.getByRole("link", { name: "Agent Plugins open standard" })).toHaveAttribute("href", "https://agent-plugins.org/specification");
});

it("switches tabs, preserves disabled rows, and dispatches confirm-gated disable and turn-off separately", async () => {
  const original = window.location.href;
  window.history.replaceState(null, "", "/admin/addons/agent-plugins");
  const off = { ...plugin, pluginId: "off-package", enabled: false, origin: "bundled" as const };
  const toggle = vi.fn(async (_row: typeof plugin) => {});
  const base = screenProps();
  const installHook = vi.fn(useAgentPluginInstall);
  const overridePort: typeof updatePort = { ...updatePort };
  const Update: typeof AgentPluginUpdateSlot = ({ expectedOldDigest, port }) => (
    <span>{port === overridePort ? "Alternate update " : "Wrong update "}{expectedOldDigest}</span>
  );
  function Screen() {
    const [plugins, setPlugins] = useState([plugin, off]);
    const [expanded, setExpanded] = useState("");
    return <AgentPlugins {...base} agentPluginInstallPort={overridePort} kit={{ ...base.kit, AgentPluginUpdateSlot: Update }}
      hooks={{ ...base.hooks, useAgentPluginInstallHook: installHook, useAgentPluginsHook: () => ({
        ...controller, agentPlugins: plugins, expandedIds: new Set([expanded]),
        onToggleExpanded: ({ pluginId }) => setExpanded(pluginId),
        onToggleEnabled: async (row) => { await toggle(row); setPlugins(previous => previous.map(p => p.pluginId === row.pluginId ? { ...p, enabled: !p.enabled } : p)); },
      }) }} />;
  }
  const user = userEvent.setup();
  try {
    renderWithAdminKit(<Screen />);
    expect(installHook).toHaveBeenCalledWith(expect.objectContaining({ port: overridePort, productName: "Acme", rules }));
    expect(screen.getByRole("tabpanel").closest("[data-theme]")).toHaveAttribute("data-theme", "midnight");
    expect(screen.getByRole("tab", { name: "Installed" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("switch", { name: "Enable Off Package" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Example" }));
    expect(screen.getByText("Alternate update digest")).toBeVisible();
    await user.click(screen.getByRole("switch", { name: "Disable Example" }));
    const dialog = within(screen.getByRole("dialog", { name: "Disable Example for this site?" }));
    expect(toggle).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toggle).not.toHaveBeenCalled();
    await user.click(screen.getByRole("switch", { name: "Disable Example" }));
    await user.click(screen.getByRole("button", { name: "Disable" }));
    expect(toggle).toHaveBeenCalledExactlyOnceWith(plugin);
    expect(await screen.findByRole("switch", { name: "Enable Example" })).not.toBeChecked();

    expect(screen.queryByRole("tab", { name: "Downloaded" })).toBeNull();
    await user.click(screen.getByRole("switch", { name: "Enable Off Package" }));
    expect(toggle.mock.calls).toEqual([[plugin], [off]]);
    await user.click(await screen.findByRole("switch", { name: "Disable Off Package" }));
    expect(screen.getByRole("dialog", { name: "Disable Off Package for this site?" })).toBeVisible();
    expect(toggle).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "Disable" }));
    expect(toggle).toHaveBeenLastCalledWith({ ...off, enabled: true });
    expect(await screen.findByRole("switch", { name: "Enable Off Package" })).not.toBeChecked();

    await user.click(screen.getByRole("tab", { name: "Marketplace" }));
    expect(screen.getByRole("heading", { name: "Nothing to browse yet" })).toBeVisible();
    expect(screen.getByText("Marketplace note")).toBeVisible();
    expect(screen.getByText("Downloaded note")).toBeVisible();
    expect(screen.getByRole("link", { name: "Read the package format" })).toHaveAttribute("href", "https://agent-plugins.org/specification");
    await user.click(screen.getByRole("tab", { name: "Add a plugin" }));
    expect(screen.getByRole("heading", { name: "Add a plugin" })).toBeVisible();
  } finally {
    window.history.replaceState(null, "", original);
  }
});

function uninstallScreenProps(overrides: Partial<AgentPluginsController> = {}): AgentPluginsProps {
  const base = screenProps(overrides);
  return { ...base, kit: { ...base.kit, AgentPluginUpdateSlot: () => <></> } };
}

it.each([false, true])("confirms an uninstall and refetches the list (delete memory: %s)", async deleteMemory => {
  const bundled = { ...plugin, pluginId: "built-in", origin: "bundled" as const };
  const base = uninstallScreenProps({ agentPlugins: [plugin, bundled] });
  const user = userEvent.setup();
  const uninstallAgentPlugin = vi.fn(async () => {});
  const listAgentPlugins = vi.fn(async () => ({ agentPlugins: [bundled] }));
  renderWithAdminKit(<AgentPlugins {...base} agentPluginsPort={{ listAgentPlugins, uninstallAgentPlugin }} />);
  expect(within(screen.getByRole("listitem", { name: "Built In" })).getByText("Built in")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Uninstall Built In" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Uninstall Example" }));
  const dialog = within(screen.getByRole("dialog", { name: "Uninstall Example" }));
  expect(dialog.getByText("The plugin’s files are permanently removed. Saved keys and connections are kept.")).toBeVisible();
  expect(uninstallAgentPlugin).not.toHaveBeenCalled();
  expect(dialog.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
  expect(dialog.getByRole("button", { name: "Close" })).toBeVisible();
  await user.click(dialog.getByRole("button", { name: deleteMemory ? "Uninstall and delete memory" : "Uninstall · keep memory" }));
  expect(uninstallAgentPlugin).toHaveBeenCalledExactlyOnceWith({ pluginId: "example", input: { deleteMemory } });
  await waitFor(() => expect(listAgentPlugins).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole("listitem", { name: "Example" })).toBeNull());
});

it("closes an open confirmation when the host port changes or the plugin stops being removable", async () => {
  const base = uninstallScreenProps();
  const user = userEvent.setup();
  const port = () => ({ listAgentPlugins: vi.fn(), uninstallAgentPlugin: vi.fn(async () => {}) });
  const first = port();
  const second = port();
  const adminKit = fakeAdminKit();
  const screenWith = (screenBase: AgentPluginsProps, agentPluginsPort: ReturnType<typeof port>) =>
    <AdminKitProvider kit={adminKit}><AgentPlugins {...screenBase} agentPluginsPort={agentPluginsPort} /></AdminKitProvider>;
  const view = render(screenWith(base, first));
  await user.click(screen.getByRole("button", { name: "Uninstall Example" }));
  view.rerender(screenWith(base, second));
  expect(screen.queryByRole("dialog", { name: "Uninstall Example" })).toBeNull();
  // Returning to the first host must not bring the old confirmation back.
  view.rerender(screenWith(base, first));
  expect(screen.queryByRole("dialog", { name: "Uninstall Example" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Uninstall Example" }));
  view.rerender(screenWith(uninstallScreenProps({ agentPlugins: [] }), first));
  expect(screen.queryByRole("dialog", { name: "Uninstall Example" })).toBeNull();
  expect(first.uninstallAgentPlugin).not.toHaveBeenCalled();
  expect(second.uninstallAgentPlugin).not.toHaveBeenCalled();
});

it("hides uninstall without a port and reports a server refusal verbatim", async () => {
  const base = uninstallScreenProps();
  renderWithAdminKit(<AgentPlugins {...base} />);
  expect(screen.queryByRole("button", { name: /^Uninstall/ })).toBeNull();
  cleanup();
  const listAgentPlugins = vi.fn();
  const uninstallAgentPlugin = vi.fn(async () => { throw new Error("A required dependency still uses this package."); });
  renderWithAdminKit(<AgentPlugins {...base} agentPluginsPort={{ listAgentPlugins, uninstallAgentPlugin }} />);
  await userEvent.click(screen.getByRole("button", { name: "Uninstall Example" }));
  await userEvent.click(screen.getByRole("button", { name: "Uninstall · keep memory" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("A required dependency still uses this package.");
  expect(screen.getByRole("listitem", { name: "Example" })).toBeVisible();
  expect(listAgentPlugins).toHaveBeenCalledOnce();
});

it("opens the eye on package files and Manage on the selected row's loaded admin surfaces", async () => {
  const surface: AgentPluginSurfaceSummary = { id: "reports", title: "Reports console", src: "/reports/index.html", actions: [] };
  const linked = { ...plugin, maturity: "untested" as const, origin: "bundled" as const };
  const inactive = { ...plugin, pluginId: "inactive", enabled: false, origin: "bundled" as const };
  const list = vi.fn<AgentPluginSurfacesPort["list"]>().mockResolvedValue({ surfaces: [surface] });
  const base = screenProps({ agentPlugins: [linked, inactive] });
  const surfacesPort = { ...base.deps.defaultAgentPluginSurfacesPort, list };
  const inspect = vi.fn();
  const Details: AgentPluginsProps["kit"]["AgentPluginDetailsModal"] = ({ plugin: selected, onClose, t, ...hooks }) => {
    if (hooks.useDetails !== base.hooks.useDetails || hooks.useAgentPluginMemoryHook !== base.hooks.useAgentPluginMemoryHook ||
        hooks.useAgentPluginDetailsViewHook !== base.hooks.useAgentPluginDetailsViewHook || hooks.useAgentPluginSurfacesHook !== base.hooks.useAgentPluginSurfacesHook) {
      throw new Error("the inspector received the wrong host hooks");
    }
    return <div role="dialog" aria-label={selected.displayName}>
      {selected.surfaces?.[0]?.title ?? t("Package files")}<button type="button" onClick={onClose}>Close inspector</button>
    </div>;
  };
  function Panel() {
    const [selected, setSelected] = useState<AgentPluginsController["inspectedPlugin"]>(null);
    return <AgentPlugins {...base} deps={{ ...base.deps, defaultAgentPluginSurfacesPort: surfacesPort }}
      kit={{ ...base.kit, AgentPluginDetailsModal: Details }}
      hooks={{ ...base.hooks, useAgentPluginsHook: () => ({
        ...base.hooks.useAgentPluginsHook(), inspectedPlugin: selected,
        inspectPlugin: (target) => { inspect(target); setSelected(target); },
        closeInspector: () => setSelected(null),
      }) }} />;
  }
  const user = userEvent.setup();
  renderWithAdminKit(<Panel />);
  const manage = await screen.findByRole("button", { name: "Manage Example" });
  expect(list).toHaveBeenCalledExactlyOnceWith({ pluginId: "example" });
  expect(screen.queryByRole("button", { name: "Manage Inactive" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Inspect package files — Example" }));
  expect(within(screen.getByRole("dialog", { name: "Example" })).getByText("Package files")).toBeVisible();
  expect(inspect).toHaveBeenLastCalledWith({ id: "example", displayName: "Example", maturity: "untested" });
  await user.click(screen.getByRole("button", { name: "Close inspector" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(manage);
  expect(within(screen.getByRole("dialog", { name: "Example" })).getByText("Reports console")).toBeVisible();
  expect(inspect).toHaveBeenLastCalledWith({ id: "example", displayName: "Example", maturity: "untested", surfaces: [surface] });
});

it("does not offer a Manage button when the surface listing settles empty", async () => {
  const base = screenProps({ agentPlugins: [{ ...plugin, origin: "bundled" }] });
  const list = vi.fn<AgentPluginSurfacesPort["list"]>().mockResolvedValue({ surfaces: [] });
  renderWithAdminKit(<AgentPlugins {...base} deps={{ ...base.deps, defaultAgentPluginSurfacesPort: { ...base.deps.defaultAgentPluginSurfacesPort, list } }} />);
  await waitFor(() => expect(list).toHaveBeenCalledExactlyOnceWith({ pluginId: "example" }));
  expect(screen.getByRole("switch", { name: "Disable Example" })).toBeChecked();
  expect(screen.queryByRole("button", { name: "Manage Example" })).toBeNull();
});

it("does not open a confirmation for a plugin that disappeared from the current list", () => {
  const base = screenProps({ agentPlugins: [] });
  const openConfirm = vi.fn(() => <div role="dialog">Unexpected confirmation</div>);
  const setPendingDisable = vi.fn();
  renderWithAdminKit(AgentPluginsOverlays({
    props: { ...base, kit: { ...base.kit, AgentPluginDisableConfirmDialog: openConfirm } },
    controller: { ...controller, agentPlugins: [] },
    pendingDisable: { pluginId: "no-longer-installed", variant: "disable" },
    pendingDisablePlugin: null,
    setPendingDisable,
  }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(openConfirm).not.toHaveBeenCalled();
  expect(setPendingDisable).not.toHaveBeenCalled();
});

it("preserves host tab and confirmation hooks and renders the host memory pane in the inspector", () => {
  const base = screenProps();
  const MemoryPanel = () => <p>Host memory pane</p>;
  const useHostAdminSurfaceFrame: AgentPluginsBinding["useHostAdminSurfaceFrame"] = () => {
    throw new Error("this inspector does not open a surface");
  };
  const DetailsModal: AgentPluginsBinding["DetailsModal"] = ({ kit, useHostAdminSurfaceFrame: frame, surfacesPort }) => {
    expect(frame).toBe(useHostAdminSurfaceFrame);
    expect(surfacesPort).toBe(base.deps.defaultAgentPluginSurfacesPort);
    expect(kit.AgentPluginMemoryPanel).toBe(MemoryPanel);
    return <MemoryPanel />;
  };
  const hooks = { ...base.hooks, useAgentPluginTabHook: vi.fn(base.hooks.useAgentPluginTabHook),
    useAgentPluginConfirmationHook: vi.fn(base.hooks.useAgentPluginConfirmationHook) };
  const binding = createAgentPluginsBinding({ hooks, deps: base.deps,
    kit: { AgentPluginMemoryPanel: MemoryPanel }, DetailsModal, useHostAdminSurfaceFrame });
  expect(binding.hooks.useAgentPluginTabHook).toBe(hooks.useAgentPluginTabHook);
  expect(binding.hooks.useAgentPluginConfirmationHook).toBe(hooks.useAgentPluginConfirmationHook);
  const Inspector = binding.kit.AgentPluginDetailsModal;
  renderWithAdminKit(<Inspector plugin={{ id: "example", displayName: "Example" }} onClose={() => {}}
    t={controller.t} useDetails={base.hooks.useDetails} useAgentPluginMemoryHook={base.hooks.useAgentPluginMemoryHook}
    useAgentPluginDetailsViewHook={base.hooks.useAgentPluginDetailsViewHook}
    useAgentPluginSurfacesHook={base.hooks.useAgentPluginSurfacesHook} />);
  expect(screen.getByText("Host memory pane")).toBeVisible();
});

it("keeps the screen mounted when the locale changes", () => {
  const base = screenProps();
  const screenIn = (locale: string) => <AdminKitProvider kit={adminKit}>
    <AgentPlugins {...base} hooks={{ ...base.hooks, useAgentPluginsHook: () => ({ ...controller, agentPlugins: [], locale }) }} />
  </AdminKitProvider>;
  const adminKit = fakeAdminKit();
  const view = render(screenIn("en"));
  const section = view.container.querySelector(".agent-plugins-section");

  view.rerender(screenIn("fr"));

  expect(section).not.toBeNull();
  expect(view.container.querySelector(".agent-plugins-section")).toBe(section);
});
