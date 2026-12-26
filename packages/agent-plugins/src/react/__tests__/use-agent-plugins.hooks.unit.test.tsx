// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { FetchQueryProvider, useFetchQuery, useFetchMutation, useCachedLoader, useInvalidate } from "@jini-ai/ui/fetch-query";
import type { AdminHttpError } from "@jini-ai/core/admin-runtime";
import { useWiredAgentPlugins, type AgentPluginListRow, type AgentPluginsDependencies } from "../use-agent-plugins.hooks.js";

it("does not let a late list read revert a confirmed toggle", async () => {
  const plugin: AgentPluginListRow = { pluginId: "plugin", version: "1", description: null, keywords: [], skills: [], mcpServerIds: [], enabled: false };
  let settle!: (value: { agentPlugins: AgentPluginListRow[] }) => void;
  const port = {
    listAgentPlugins: vi.fn().mockResolvedValueOnce({ agentPlugins: [plugin] })
      .mockImplementation(() => new Promise<{ agentPlugins: AgentPluginListRow[] }>((resolve) => { settle = resolve; })),
    setAgentPluginEnabled: vi.fn(async () => ({ agentPlugin: { ...plugin, enabled: true } })),
    getAgentPluginFiles: vi.fn(),
  };
  const wrapper = ({ children }: { children: ReactNode }) => <FetchQueryProvider>{children}</FetchQueryProvider>;
  const { result } = renderHook(() => useWiredAgentPlugins({ port, useAdminLocaleHook: () => "en",
    useFetchQuery, useFetchMutation, useCachedLoader, useInvalidate, useContentRefreshSubscription: () => {},
    resource: "agent-plugins", translatePlugins: ({ key }) => key, describeApiError: ({ fallback }) => fallback,
    isApiError: (error): error is AdminHttpError => error instanceof Error && "status" in error,
    toggleRefusalKeys: {},
  }), { wrapper });
  await waitFor(() => expect(result.current.agentPlugins).toEqual([plugin]));
  await act(async () => { await result.current.onToggleEnabled(plugin); });
  await waitFor(() => expect(port.listAgentPlugins).toHaveBeenCalledTimes(2));
  expect(result.current.agentPlugins?.[0]?.enabled).toBe(true);
  await act(async () => settle({ agentPlugins: [plugin] }));
  expect(result.current.agentPlugins?.[0]?.enabled).toBe(true);
});

const firstRow: AgentPluginListRow = { pluginId: "alpha", version: "1.0.0", description: null, keywords: [], skills: [], mcpServerIds: [], enabled: false };
const secondRow: AgentPluginListRow = { ...firstRow, pluginId: "beta", version: "3.0.0" };

function renderPlugins(port: Parameters<typeof useWiredAgentPlugins>[0]["port"], options: Pick<Partial<AgentPluginsDependencies>, "useContentRefreshSubscription"> = {}) {
  const wrapper = ({ children }: { children: ReactNode }) => <FetchQueryProvider>{children}</FetchQueryProvider>;
  return renderHook(() => useWiredAgentPlugins({
    port, useAdminLocaleHook: () => "fr", useFetchQuery, useFetchMutation, useCachedLoader, useInvalidate,
    useContentRefreshSubscription: options.useContentRefreshSubscription ?? (() => {}), resource: "agent-plugins",
    translatePlugins: ({ locale, key }) => locale + ":" + key,
    describeApiError: ({ fallback }) => "fallback:" + fallback,
    isApiError: (error): error is AdminHttpError => error instanceof Error && "status" in error,
    toggleRefusalKeys: { PLUGIN_NOT_READY: "not ready" },
  }), { wrapper });
}

it("install adds a new row and replaces an existing revision in place", async () => {
  const { result } = renderPlugins({
    listAgentPlugins: async () => ({ agentPlugins: [firstRow, secondRow] }),
    setAgentPluginEnabled: async () => { throw new Error("unexpected toggle"); }, getAgentPluginFiles: vi.fn(),
  });
  await waitFor(() => expect(result.current.agentPlugins).toEqual([firstRow, secondRow]));
  const updated = { ...firstRow, version: "2.0.1" };
  const added = { ...firstRow, pluginId: "gamma" };
  act(() => result.current.onInstalled(updated));
  act(() => result.current.onInstalled(added));
  expect(result.current.agentPlugins).toEqual([updated, secondRow, added]);
});

it("keeps expansion independent per row, closes the inspector and binds translation to the admin locale", async () => {
  const view = renderPlugins({ listAgentPlugins: async () => ({ agentPlugins: [firstRow, secondRow] }),
    setAgentPluginEnabled: vi.fn(), getAgentPluginFiles: vi.fn() });
  await waitFor(() => expect(view.result.current.agentPlugins).toEqual([firstRow, secondRow]));
  expect(view.result.current.t("Plugin settings")).toBe("fr:Plugin settings");
  act(() => view.result.current.onToggleExpanded({ pluginId: "alpha" }));
  act(() => view.result.current.onToggleExpanded({ pluginId: "beta" }));
  expect([...view.result.current.expandedIds]).toEqual(["alpha", "beta"]);
  act(() => view.result.current.onToggleExpanded({ pluginId: "alpha" }));
  expect([...view.result.current.expandedIds]).toEqual(["beta"]);
  const inspected = { id: "beta", displayName: "Beta tools" };
  act(() => view.result.current.inspectPlugin(inspected));
  expect(view.result.current.inspectedPlugin).toEqual(inspected);
  act(() => view.result.current.closeInspector());
  expect(view.result.current.inspectedPlugin).toBeNull();
  view.unmount();
});

it("refresh notifications reconcile the list through the shared query", async () => {
  const listAgentPlugins = vi.fn().mockResolvedValueOnce({ agentPlugins: [firstRow] })
    .mockResolvedValueOnce({ agentPlugins: [secondRow] });
  let refresh!: () => void;
  const subscription = vi.fn<AgentPluginsDependencies["useContentRefreshSubscription"]>(({ onRefresh }) => { refresh = onRefresh; });
  const view = renderPlugins({ listAgentPlugins, setAgentPluginEnabled: vi.fn(), getAgentPluginFiles: vi.fn() },
    { useContentRefreshSubscription: subscription });
  await waitFor(() => expect(view.result.current.agentPlugins).toEqual([firstRow]));
  expect(subscription.mock.calls[0]?.[0].resource).toBe("agent-plugins");
  await act(async () => refresh());
  await waitFor(() => expect(view.result.current.agentPlugins).toEqual([secondRow]));
  expect(listAgentPlugins).toHaveBeenCalledTimes(2);
  view.unmount();
});

it("deduplicates same-render toggles by plugin ID while allowing another row to save", async () => {
  const rows = [firstRow, secondRow];
  const setAgentPluginEnabled = vi.fn(async ({ pluginId }: { pluginId: string }) => ({
    agentPlugin: { ...(pluginId === firstRow.pluginId ? firstRow : secondRow), enabled: true },
  }));
  const view = renderPlugins({
    listAgentPlugins: async () => ({ agentPlugins: rows }),
    setAgentPluginEnabled, getAgentPluginFiles: vi.fn(),
  });
  await waitFor(() => expect(view.result.current.agentPlugins).toEqual(rows));
  const toggle = view.result.current.onToggleEnabled;
  await act(async () => {
    await Promise.all([toggle(firstRow), toggle({ ...firstRow }), toggle(secondRow)]);
  });
  expect(setAgentPluginEnabled.mock.calls).toEqual([
    [{ pluginId: "alpha", input: { enabled: true } }],
    [{ pluginId: "beta", input: { enabled: true } }],
  ]);
  expect([...view.result.current.togglingIds]).toEqual([]);
  view.unmount();
});

it("a second toggle of a saving row is ignored until the confirmed response arrives", async () => {
  const confirmed = { ...firstRow, enabled: true };
  let finish!: (value: { agentPlugin: AgentPluginListRow }) => void;
  const pending = new Promise<{ agentPlugin: AgentPluginListRow }>(resolve => { finish = resolve; });
  const setAgentPluginEnabled = vi.fn(() => pending);
  const listAgentPlugins = vi.fn().mockResolvedValueOnce({ agentPlugins: [firstRow, secondRow] })
    .mockResolvedValue({ agentPlugins: [confirmed, secondRow] });
  const view = renderPlugins({ listAgentPlugins,
    setAgentPluginEnabled, getAgentPluginFiles: vi.fn() });
  await waitFor(() => expect(view.result.current.agentPlugins).toEqual([firstRow, secondRow]));
  let saving!: Promise<void>;
  act(() => { saving = view.result.current.onToggleEnabled(firstRow); });
  expect([...view.result.current.togglingIds]).toEqual(["alpha"]);
  expect(view.result.current.agentPlugins).toEqual([firstRow, secondRow]);
  await act(async () => { await view.result.current.onToggleEnabled(firstRow); });
  expect(setAgentPluginEnabled.mock.calls).toEqual([[{ pluginId: "alpha", input: { enabled: true } }]]);
  await act(async () => { finish({ agentPlugin: confirmed }); await saving; });
  expect(view.result.current.agentPlugins).toEqual([confirmed, secondRow]);
  expect([...view.result.current.togglingIds]).toEqual([]);
  view.unmount();
});

it("a toggle before the first list settles preserves loading until the list can publish", async () => {
  const confirmed = { ...firstRow, enabled: true };
  let finish!: (response: { agentPlugins: AgentPluginListRow[] }) => void;
  const pending = new Promise<{ agentPlugins: AgentPluginListRow[] }>(resolve => { finish = resolve; });
  const listAgentPlugins = vi.fn(() => pending);
  const view = renderPlugins({ listAgentPlugins,
    setAgentPluginEnabled: async () => ({ agentPlugin: confirmed }), getAgentPluginFiles: vi.fn() });
  await waitFor(() => expect(listAgentPlugins).toHaveBeenCalledTimes(1));
  await act(async () => { await view.result.current.onToggleEnabled(firstRow); });
  expect(view.result.current.agentPlugins).toBeNull();
  await act(async () => finish({ agentPlugins: [confirmed] }));
  await waitFor(() => expect(view.result.current.agentPlugins).toEqual([confirmed]));
  view.unmount();
});

it("an API error without a refusal code uses the localized fallback and releases its saving row", async () => {
  const view = renderPlugins({ listAgentPlugins: async () => ({ agentPlugins: [firstRow] }),
    setAgentPluginEnabled: async () => { throw Object.assign(new Error("transport failed"), { status: 502 }); }, getAgentPluginFiles: vi.fn() });
  await waitFor(() => expect(view.result.current.agentPlugins).toEqual([firstRow]));
  await act(async () => { await view.result.current.onToggleEnabled(firstRow); });
  expect(view.result.current.toggleError).toBe("fallback:fr:failed to update agent plugin");
  expect(view.result.current.agentPlugins).toEqual([firstRow]);
  expect([...view.result.current.togglingIds]).toEqual([]);
  view.unmount();
});

it("install while the first list is pending does not let an earlier empty result hide the new plugin", async () => {
  let complete!: (response: { agentPlugins: AgentPluginListRow[] }) => void;
  const pending = new Promise<{ agentPlugins: AgentPluginListRow[] }>(resolve => { complete = resolve; });
  const listAgentPlugins = vi.fn(() => pending);
  const { result } = renderPlugins({ listAgentPlugins, setAgentPluginEnabled: vi.fn(), getAgentPluginFiles: vi.fn() });
  await waitFor(() => expect(listAgentPlugins).toHaveBeenCalledTimes(1));
  expect(result.current.agentPlugins).toBeNull();
  act(() => result.current.onInstalled(secondRow));
  expect(result.current.agentPlugins).toEqual([secondRow]);
  await act(async () => complete({ agentPlugins: [] }));
  expect(result.current.agentPlugins).toEqual([secondRow]);
});

it("publishes localized load and toggle errors without inventing a confirmed activation", async () => {
  const listFault = new Error("private list failure");
  const failed = renderPlugins({ listAgentPlugins: async () => { throw listFault; },
    setAgentPluginEnabled: vi.fn(), getAgentPluginFiles: vi.fn() });
  await waitFor(() => expect(failed.result.current.error).toBe("fallback:fr:failed to load agent plugins"));
  expect(failed.result.current.agentPlugins).toBeNull();
  failed.unmount();

  const setAgentPluginEnabled = vi.fn<Parameters<typeof useWiredAgentPlugins>[0]["port"]["setAgentPluginEnabled"]>()
    .mockRejectedValueOnce(Object.assign(new Error("server English"), { status: 409, code: "PLUGIN_NOT_READY" }))
    .mockRejectedValueOnce(new Error("upstream unavailable"));
  const { result } = renderPlugins({
    listAgentPlugins: async () => ({ agentPlugins: [firstRow] }), setAgentPluginEnabled, getAgentPluginFiles: vi.fn(),
  });
  await waitFor(() => expect(result.current.agentPlugins).toEqual([firstRow]));
  await act(async () => { await result.current.onToggleEnabled(firstRow); });
  expect(result.current.toggleError).toBe("fr:not ready");
  expect(result.current.error).toBeNull();
  expect(result.current.agentPlugins).toEqual([firstRow]);
  expect([...result.current.togglingIds]).toEqual([]);
  await act(async () => { await result.current.onToggleEnabled(firstRow); });
  expect(result.current.toggleError).toBe("fallback:fr:failed to update agent plugin");
  expect(result.current.agentPlugins).toEqual([firstRow]);
  expect(setAgentPluginEnabled.mock.calls).toEqual([
    [{ pluginId: "alpha", input: { enabled: true } }], [{ pluginId: "alpha", input: { enabled: true } }],
  ]);
});

it("a toggle the server saved and then refused shows the saved switch and the error", async () => {
  const listAgentPlugins = vi.fn().mockResolvedValueOnce({ agentPlugins: [firstRow] })
    .mockResolvedValue({ agentPlugins: [{ ...firstRow, enabled: true }] });
  const view = renderPlugins({ listAgentPlugins,
    setAgentPluginEnabled: async () => { throw new Error("follow-up step failed"); }, getAgentPluginFiles: vi.fn() });
  await waitFor(() => expect(view.result.current.agentPlugins).toEqual([firstRow]));
  await act(async () => { await view.result.current.onToggleEnabled(firstRow); });
  await waitFor(() => expect(view.result.current.agentPlugins?.[0]?.enabled).toBe(true));
  expect(view.result.current.toggleError).toBe("fallback:fr:failed to update agent plugin");
  view.unmount();
});
