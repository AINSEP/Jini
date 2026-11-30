// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Plugins } from "../Plugins.js";
import { usePlugins } from "../hooks/use-plugins.hooks.js";
import type { PluginsPort } from "../hooks/plugins-port.hooks.js";
import { english, folderZipper, isInstallRefusal, PluginQueryHarness } from "./plugin-hook-test-fixtures.js";
import { makeRules } from "./plugin-rules-fixture.js";
import { managementPlugin, managementProps } from "./plugin-management-fixtures.js";

afterEach(cleanup);

function mountManagement({ refuseRemoval = false }: { refuseRemoval?: boolean }, _optional = {}) {
  let rows = [managementPlugin({ id: "Metrics", enabled: true }), managementPlugin({ id: "Shipped", source: "built-in" })];
  const unexpected = async (): Promise<never> => { throw new Error("This management action was not requested"); };
  const setPluginEnabled = vi.fn<PluginsPort["setPluginEnabled"]>(async ({ id, patch }) => {
    rows = rows.map((row) => row.id === id ? { ...row, enabled: patch.enabled } : row);
    return { plugin: { id, version: "0.2.0", enabled: patch.enabled, updatedAt: "2026-11-30" }, changeSetId: "toggle" };
  });
  const uninstallPlugin = vi.fn<PluginsPort["uninstallPlugin"]>(async ({ id }) => {
    if (refuseRemoval) throw new Error("Turn Metrics off in every workspace before removing it.");
    rows = rows.filter((row) => row.id !== id);
    return { pluginId: id, trashed: true };
  });
  const port: PluginsPort = { listPlugins: async () => ({ plugins: rows }), setPluginEnabled, uninstallPlugin,
    getPluginFiles: unexpected, getProviderSettings: unexpected, saveProviderSettings: unexpected };
  const usePluginsHook = () => usePlugins({ port, locale: "en", t: english, translate: ({ key }) => key,
    folderZip: folderZipper(), isApiError: isInstallRefusal, rules: makeRules(),
    installPort: { preview: unexpected, install: unexpected } });
  render(<PluginQueryHarness><Plugins {...managementProps({ usePluginsHook })} /></PluginQueryHarness>);
  return { setPluginEnabled, uninstallPlugin };
}

it("turns off in place, cancels removal without a write, then confirms removal of the named package", async () => {
  const user = userEvent.setup();
  const { setPluginEnabled, uninstallPlugin } = mountManagement({});
  await user.click(await screen.findByRole("switch", { name: "Disable Metrics" }));
  expect(setPluginEnabled).toHaveBeenCalledExactlyOnceWith({ id: "Metrics", patch: { enabled: false } });
  const off = await screen.findByRole("switch", { name: "Enable Metrics" });
  expect(off).not.toBeChecked();
  expect(screen.getByRole("listitem", { name: "Metrics" })).toBeVisible();
  await waitFor(() => expect(off).toBeEnabled());
  await user.click(off);
  const on = await screen.findByRole("switch", { name: "Disable Metrics" });
  expect(on).toBeChecked();
  await waitFor(() => expect(on).toBeEnabled());
  await user.click(on);
  expect(setPluginEnabled.mock.calls).toEqual([
    [{ id: "Metrics", patch: { enabled: false } }], [{ id: "Metrics", patch: { enabled: true } }],
    [{ id: "Metrics", patch: { enabled: false } }],
  ]);
  await screen.findByRole("switch", { name: "Enable Metrics" });
  const remove = screen.getByRole("button", { name: "Remove Metrics" });
  await waitFor(() => expect(remove).toBeEnabled());
  await user.click(remove);
  const title = 'Move "Metrics" to trash?';
  const first = within(screen.getByRole("dialog", { name: title }));
  expect(first.getByText("This removes it for all workspaces on this site. You can restore it from the Trash for 60 days.")).toBeVisible();
  expect(uninstallPlugin).not.toHaveBeenCalled();
  await user.click(first.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(uninstallPlugin).not.toHaveBeenCalled();
  await user.click(remove);
  await user.click(within(screen.getByRole("dialog", { name: title })).getByRole("button", { name: "Move to trash" }));
  await waitFor(() => expect(screen.queryByRole("listitem", { name: "Metrics" })).toBeNull());
  expect(uninstallPlugin).toHaveBeenCalledExactlyOnceWith({ id: "Metrics" });
  expect(screen.getByRole("listitem", { name: "Shipped" })).toBeVisible();
  expect(screen.getByRole("switch", { name: "Enable Shipped" })).not.toBeChecked();
});

it("keeps the package and the specific refusal visible when another workspace prevents confirmed removal", async () => {
  const user = userEvent.setup();
  const { uninstallPlugin } = mountManagement({ refuseRemoval: true });
  await user.click(await screen.findByRole("switch", { name: "Disable Metrics" }));
  const remove = await screen.findByRole("button", { name: "Remove Metrics" });
  await waitFor(() => expect(remove).toBeEnabled());
  await user.click(remove);
  await user.click(within(screen.getByRole("dialog", { name: 'Move "Metrics" to trash?' })).getByRole("button", { name: "Move to trash" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Turn Metrics off in every workspace before removing it.");
  expect(screen.getByRole("listitem", { name: "Metrics" })).toBeVisible();
  expect(screen.getByRole("switch", { name: "Enable Metrics" })).not.toBeChecked();
  expect(uninstallPlugin).toHaveBeenCalledExactlyOnceWith({ id: "Metrics" });
});
