import { vi } from "vitest";
import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";
import { TabBar } from "../../../react/kit.js";
import type { PluginsProps } from "../Plugins.js";
import type { PluginsController } from "../hooks/use-plugins.hooks.js";
import { AddPluginPanel } from "../AddPluginPanel.js";
import { PluginPackageFilesModal } from "../PluginPackageFilesModal.js";
import { PluginRemoveConfirmDialog } from "../PluginRemoveConfirmDialog.js";
import { PluginRow } from "../PluginRow.js";
import { PluginRulesProvider } from "../rules-context.js";
import { DownloadedTabIcon, InstalledTabIcon, MarketplaceTabIcon, PluginTrashIcon } from "../plugins-visuals.js";
import { makeRules } from "./plugin-rules-fixture.js";

export function managementPlugin({ id, ...fields }: Partial<AdminPluginDto> & { id: string }): AdminPluginDto {
  return { name: id, version: "0.2.0", source: "site", tier: "tier-3", status: "valid", enabled: false,
    quarantine: null, errors: [], conflicts: [], ...fields, id };
}

export function managementController({ plugins, ...fields }: Partial<PluginsController> & { plugins: AdminPluginDto[] }): PluginsController {
  return {
    plugins, error: null, rowError: null, rowSavingId: null, expandedIds: new Set(),
    onToggleEnabled: vi.fn(async () => {}), onRemovePlugin: vi.fn(async () => {}), onToggleExpanded: vi.fn(),
    inspectedPlugin: null, onInspectPlugin: vi.fn(), onCloseInspector: vi.fn(), settingsPlugin: null,
    onOpenSettings: vi.fn(), onCloseSettings: vi.fn(), onSettingsSaved: vi.fn(), settingsNotice: null,
    dismissSettingsNotice: vi.fn(), pendingRemovePlugin: null, onRequestRemove: vi.fn(),
    onConfirmRemove: vi.fn(), onCancelRemove: vi.fn(), t: (key) => key, locale: "en", ...fields,
  };
}

export function managementProps({ usePluginsHook }: Pick<PluginsProps["hooks"], "usePluginsHook">): PluginsProps {
  const rules = makeRules();
  const unexpectedRead = (): never => { throw new Error("Package inspection was not requested"); };
  return {
    hooks: { usePluginsHook, useAdminLocale: () => "en", useWiredPluginPackageFiles: unexpectedRead,
      useWiredPluginProviderSettings: unexpectedRead, useProviderSettingsFocus: () => {} },
    kit: { PluginRulesProvider, PluginRow, AddPluginPanel, PluginPackageFilesModal, PluginRemoveConfirmDialog,
      InstalledTabIcon, DownloadedTabIcon, MarketplaceTabIcon, PluginTrashIcon, TabBar,
      Toast: () => null, PluginProviderSettingsDialog: () => null },
    deps: { pluginRules: rules, pluginRemoveAriaLabel: rules.pluginRemoveAriaLabel, pluginRemoveBlocker: rules.pluginRemoveBlocker,
      pluginToggleAriaLabel: rules.pluginToggleAriaLabel, pluginToggleControl: rules.pluginToggleControl,
      translateAdminNavLabel: ({ key }) => key, onTabChange: vi.fn(), productName: "Acme",
      builtInNote: "Built-in packages ship with Acme.", marketplaceNote: "Marketplace is planned." },
  };
}
