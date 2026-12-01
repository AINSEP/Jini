// @vitest-environment jsdom
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { renderWithAdminKit } from "../../../react/__tests__/render-with-admin-kit.js";
import { Plugins } from "../Plugins.js";
import { createPluginsDictionary, PLUGINS_DICT_TEMPLATE } from "../plugins-i18n.js";
import { managementController, managementPlugin, managementProps } from "./plugin-management-fixtures.js";

afterEach(cleanup);

it.each([undefined, "downloaded"])("shows one complete management list for tab=%s", (tabId) => {
  const plugins = [managementPlugin({ id: "On", enabled: true }), managementPlugin({ id: "Off" }),
    managementPlugin({ id: "Shipped", source: "built-in" })];
  const controller = managementController({ plugins });
  renderWithAdminKit(<Plugins {...managementProps({ usePluginsHook: () => controller })} tabId={tabId} />);
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Installed", "Add a plugin", "Marketplace"]);
  expect(screen.getByRole("tab", { name: "Installed" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getAllByRole("listitem").map((row) => row.getAttribute("aria-label"))).toEqual(["On", "Off", "Shipped"]);
  expect(screen.getByRole("switch", { name: "Disable On" })).toBeChecked();
  expect(screen.getByRole("switch", { name: "Enable Off" })).not.toBeChecked();
  expect(screen.getByRole("switch", { name: "Enable Shipped" })).not.toBeChecked();
});

it("labels shipped packages and offers only their switch while keeping site removal in the same list", async () => {
  const shipped = managementPlugin({ id: "Shipped", source: "built-in" });
  const added = managementPlugin({ id: "Added" });
  const controller = managementController({ plugins: [shipped, added] });
  const user = userEvent.setup();
  renderWithAdminKit(<Plugins {...managementProps({ usePluginsHook: () => controller })} />);
  const builtIn = within(screen.getByRole("listitem", { name: "Shipped" }));
  const site = within(screen.getByRole("listitem", { name: "Added" }));
  // The collapsed details retain the same source fact; assert the visible badge separately.
  expect(builtIn.getByText("Built in — ships with Acme", { ignore: "script, style, [hidden] *" })).toBeVisible();
  expect(builtIn.getByText("Built in — ships with Acme", { selector: "dd" })).not.toBeVisible();
  expect(builtIn.queryByRole("button", { name: /Remove/ })).toBeNull();
  expect(site.queryByText("Built in — ships with Acme")).toBeNull();
  await user.click(builtIn.getByRole("switch", { name: "Enable Shipped" }));
  expect(controller.onToggleEnabled).toHaveBeenCalledExactlyOnceWith(shipped);
  await user.click(site.getByRole("button", { name: "Remove Added" }));
  expect(controller.onRequestRemove).toHaveBeenCalledExactlyOnceWith(added);
  expect(controller.onRemovePlugin).not.toHaveBeenCalled();
});

it("explains enabled removal refusal and locks both mutations while a row is saving", async () => {
  const active = managementPlugin({ id: "Active", enabled: true });
  const busy = managementPlugin({ id: "Busy" });
  const controller = managementController({ plugins: [active, busy], rowSavingId: busy.id });
  const user = userEvent.setup();
  renderWithAdminKit(<Plugins {...managementProps({ usePluginsHook: () => controller })} />);
  const blocked = screen.getByRole("button", { name: "Remove Active — unavailable" });
  expect(blocked).toBeDisabled();
  expect(blocked).toHaveAccessibleDescription("Turn a plugin off on Installed before removing it.");
  expect(screen.getByRole("switch", { name: "Disable Active" })).toBeEnabled();
  const toggle = screen.getByRole("switch", { name: "Enable Busy" });
  const remove = screen.getByRole("button", { name: "Remove Busy" });
  expect(toggle).toBeDisabled();
  expect(remove).toBeDisabled();
  await user.click(blocked);
  await user.click(toggle);
  await user.click(remove);
  expect(controller.onToggleEnabled).not.toHaveBeenCalled();
  expect(controller.onRequestRemove).not.toHaveBeenCalled();
});

it.each(["invalid", "incompatible"] as const)("keeps an off %s package inspectable and removable with a disabled switch", async (status) => {
  const plugin = managementPlugin({ id: "Rejected", status });
  const controller = managementController({ plugins: [plugin] });
  const user = userEvent.setup();
  renderWithAdminKit(<Plugins {...managementProps({ usePluginsHook: () => controller })} />);
  const toggle = screen.getByRole("switch", { name: "Enable Rejected" });
  expect(toggle).not.toBeChecked();
  expect(toggle).toBeDisabled();
  await user.click(toggle);
  expect(controller.onToggleEnabled).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Inspect package files — Rejected" }));
  expect(controller.onInspectPlugin).toHaveBeenCalledExactlyOnceWith("Rejected");
  await user.click(screen.getByRole("button", { name: "Remove Rejected" }));
  expect(controller.onRequestRemove).toHaveBeenCalledExactlyOnceWith(plugin);
});

it("keeps an enabled invalid package switch available to turn it off", async () => {
  const plugin = managementPlugin({ id: "Quarantined", status: "invalid", enabled: true });
  const controller = managementController({ plugins: [plugin] });
  const user = userEvent.setup();
  renderWithAdminKit(<Plugins {...managementProps({ usePluginsHook: () => controller })} />);
  const toggle = screen.getByRole("switch", { name: "Disable Quarantined" });
  expect(toggle).toBeChecked();
  expect(toggle).toBeEnabled();
  await user.click(toggle);
  expect(controller.onToggleEnabled).toHaveBeenCalledExactlyOnceWith(plugin);
  expect(screen.getByRole("button", { name: "Remove Quarantined — unavailable" })).toBeDisabled();
});

it("translates the new install destination in every plugins locale", () => {
  const key = "{name} is installed and switched off. Turn it on in Installed.";
  const { t } = createPluginsDictionary({ commonDictionary: {}, productName: "Acme" });
  for (const [locale, entries] of Object.entries(PLUGINS_DICT_TEMPLATE)) {
    expect(entries[key], locale).toContain("{name}");
    expect(t({ locale, key }), locale).not.toBe(key);
  }
  expect(t({ locale: "es", key })).toBe("{name} está instalado y desactivado. Actívalo en Instalado.");
});
