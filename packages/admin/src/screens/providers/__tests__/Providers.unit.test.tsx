// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { fakeAdminKit } from "../../../react/testing-kit.js";
import { navigateProvidersTab } from "../Providers.hooks.js";
import { bindProvidersPanels, createProvidersBinding } from "../providers-binding.js";
import { bindProviders, mcpServerProvidersTab, type ProvidersProps } from "../Providers.js";

it("switches from a clean External MCP tab to the Always allow deep link without adding a history entry", async () => {
  const user = userEvent.setup();
  const url = window.location.href;
  const state = window.history.state;
  const restartLabel = vi.fn(() => "Restart to apply");
  const dependency = { port: { fetchSources: async () => [], addSource: async () => ({ ok: true }), removeSource: async () => true } };
  const wiredFallback = () => ({ dependencies: dependency, restartRequired: false });
  const fallbackIntegrations = () => { throw new Error("not in the Webhooks tab"); };
  const kit: ProvidersProps["kit"] = {
    TabBar: fakeAdminKit().components.TabBar,
    I18nProvider: ({ children }) => <>{children}</>,
    ExternalMcpSettingsPanel: ({ dependencies, showTitle, saveStatusLabel }) =>
      <p>{dependencies === dependency && !showTitle ? (saveStatusLabel ?? "No pending restart") : "Incorrect MCP configuration"}</p>,
    AlwaysAllowPanel: () => <p>Workspace approvals</p>,
    McpServer: () => <p>MCP server setup</p>,
    Webhooks: () => <p>Webhook setup</p>,
    ComingSoonPanel: ({ children }) => <>{children}</>,
  };
  const onTabChange = vi.fn(({ nextTabId }: { nextTabId: string }) => navigateProvidersTab({ nextTabId, routePath: "/connections" }));
  const binding = createProvidersBinding({
    kit, useAlwaysAllowHook: () => { throw new Error("test uses its own approvals view"); }, hooks: { useAdminThemeBoundary: () => ({}), useAdminLocale: () => "en", useExternalMcp: wiredFallback, useIntegrationsHook: fallbackIntegrations },
    deps: { dictionaries: {}, t: ({ key }) => key, tIntegrations: ({ key }) => key, restartLabel, mcpServerHandleLabel: "MCP server", onTabChange },
  });
  const Bound = bindProviders({ ...binding, kit: { ...binding.kit, AlwaysAllowPanel: kit.AlwaysAllowPanel } });
  try {
    history.replaceState(null, "", "/admin/connections?tab=external-mcp");
    const length = history.length;
    const view = render(<Bound tabId="external-mcp" />);
    expect(screen.getByText("No pending restart")).toBeInTheDocument();
    expect(restartLabel).not.toHaveBeenCalled();
    expect(screen.queryByText("Workspace approvals")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Always allow" }));
    expect(location.pathname + location.search).toBe("/admin/connections?tab=always-allow");
    expect(history.length).toBe(length);
    expect(onTabChange).toHaveBeenCalledExactlyOnceWith({ nextTabId: "always-allow" });
    view.rerender(<Bound tabId={new URLSearchParams(location.search).get("tab")} />);
    expect(screen.getByRole("tab", { name: "Always allow" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Workspace approvals")).toBeInTheDocument();
    expect(screen.queryByText("No pending restart")).toBeNull();
  } finally {
    history.replaceState(state, "", url);
  }
});

it("takes a host tab list and mounts External MCP alone as a panel", async () => {
  const user = userEvent.setup();
  const useExternalMcp = vi.fn(() => ({ dependencies: { port: { fetchSources: async () => [], addSource: async () => ({ ok: true }), removeSource: async () => true } }, restartRequired: false }));
  const binding = createProvidersBinding({
    kit: {
      TabBar: fakeAdminKit().components.TabBar,
      I18nProvider: ({ children }) => <>{children}</>,
      ExternalMcpSettingsPanel: () => <p>Servers</p>,
      McpServer: () => null,
      Webhooks: () => null,
      ComingSoonPanel: ({ children }) => <>{children}</>,
    },
    useAlwaysAllowHook: () => { throw new Error("not shown"); },
    hooks: {
      useAdminThemeBoundary: () => ({}), useAdminLocale: () => "en",
      useExternalMcp,
      useIntegrationsHook: () => { throw new Error("not shown"); },
    },
    deps: { dictionaries: {}, t: ({ key }) => key, tIntegrations: ({ key }) => key, restartLabel: () => "", mcpServerHandleLabel: "MCP server", onTabChange: () => {} },
  });
  const Bound = bindProviders(binding);
  const page = render(<Bound tabs={[mcpServerProvidersTab, { id: "mine", label: "Mine", render: () => <p>Host body</p> }]} tabId="mine" />);
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  expect(screen.getByText("Host body")).toBeInTheDocument();
  page.unmount();

  // With no tabId the screen keeps the selection itself; the first tab is the default.
  const own = render(<Bound tabs={[mcpServerProvidersTab, { id: "mine", label: "Mine", render: () => <p>Host body</p> }]} />);
  await user.click(screen.getByRole("tab", { name: "Mine" }));
  expect(screen.getByText("Host body")).toBeInTheDocument();
  own.unmount();
  expect(useExternalMcp).not.toHaveBeenCalled();

  const { ExternalMcp } = bindProvidersPanels(binding);
  render(<ExternalMcp />);
  expect(screen.getByText("Servers")).toBeInTheDocument();
  expect(screen.queryByRole("tab")).toBeNull();
});
