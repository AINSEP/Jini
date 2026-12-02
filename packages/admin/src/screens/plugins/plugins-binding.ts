import type { PluginsProps } from "./Plugins.js";
import { PluginRulesProvider } from "./rules-context.js";
import { PluginPackageFilesModal } from "./PluginPackageFilesModal.js";
import { PluginRemoveConfirmDialog } from "./PluginRemoveConfirmDialog.js";
import { PluginRow } from "./PluginRow.js";
import { AddPluginPanel } from "./AddPluginPanel.js";
import { InstalledTabIcon, DownloadedTabIcon, MarketplaceTabIcon, PluginTrashIcon } from "./plugins-visuals.js";

type RuleKeys = "pluginRemoveAriaLabel" | "pluginRemoveBlocker" | "pluginToggleAriaLabel" | "pluginToggleControl";
export interface PluginsBinding {
  kit: Pick<PluginsProps["kit"], "Toast" | "TabBar" | "PluginProviderSettingsDialog">;
  hooks: PluginsProps["hooks"];
  deps: Omit<PluginsProps["deps"], RuleKeys>;
}

/** Keep the shared rows and dialogs together while host navigation and provider settings stay injected. */
export function createPluginsBinding({ kit, hooks, deps }: PluginsBinding, _optional = {}): Pick<PluginsProps, "kit" | "hooks" | "deps"> {
  const { pluginRemoveAriaLabel, pluginRemoveBlocker, pluginToggleAriaLabel, pluginToggleControl } = deps.pluginRules;
  return {
    kit: { ...kit, PluginRulesProvider, PluginPackageFilesModal, PluginRemoveConfirmDialog, PluginRow,
      AddPluginPanel, InstalledTabIcon, DownloadedTabIcon, MarketplaceTabIcon, PluginTrashIcon },
    hooks,
    deps: { ...deps, pluginRemoveAriaLabel, pluginRemoveBlocker, pluginToggleAriaLabel, pluginToggleControl },
  };
}
