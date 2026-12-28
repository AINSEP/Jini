import { AgentPluginMarketplace } from "./AgentPluginMarketplace.js";
import { addPluginTabSoonTag, marketplaceTabSoonTag } from "./add-plugin-tab-soon.js";
import type { AgentPluginInstallPort } from "../integrations/agent-plugin-ports.js";
import type { AgentPluginListRow } from "../../agent-plugins/models.js";
import { type SettingsDialogTab } from "../../react/kit.js";
import { InstalledIcon, MarketplaceIcon, UploadIcon } from "./agent-plugins-visuals.js";
import type { useAgentPluginInstall } from "./hooks/use-agent-plugin-install.hooks.js";
import type { AgentPluginsProps, AgentPluginsController } from "./AgentPlugins.js";
import { AgentPluginListPanel, MarketplacePanel } from "./AgentPluginLists.js";
export function agentPluginsTabs(required: {
  props: AgentPluginsProps;
  controller: AgentPluginsController;
  installController: ReturnType<typeof useAgentPluginInstall>;
  uninstallNoteId?: string | undefined;
  uninstallingId?: string | null | undefined;
  uninstallError?: string | null | undefined;
  onRequestUninstall?: ((plugin: AgentPluginListRow) => void) | undefined;
  agentPluginInstallPort: AgentPluginInstallPort;
  onRequestToggleEnabled: (plugin: AgentPluginListRow) => void;
  /** Kept for callers that still bind the former toggle-only removal action. */
  onRequestRemove?: (plugin: AgentPluginListRow) => void;
}, _optional = {}): SettingsDialogTab[] {
  return [installedAgentPluginsTab(required), addAgentPluginsTab(required), marketplaceAgentPluginsTab(required)];
}

function installedAgentPluginsTab(required: Parameters<typeof agentPluginsTabs>[0], _optional = {}): SettingsDialogTab {
  const { props, controller, uninstallNoteId, onRequestToggleEnabled, agentPluginInstallPort, onRequestUninstall, uninstallingId, uninstallError } = required;
  const { hooks, deps, kit } = props;
  const { t } = controller;

  return {
      id: "installed",
      label: t("Installed"),
      icon: <InstalledIcon />,
      title: t("Agent Plugins"),
      subtitle: t("Portable packages installed for this workspace."),
      panel: (
        <AgentPluginListPanel
          {...{ hooks, deps, kit }}
          controller={controller}
          sectionLabel={t("Installed Agent Plugins")}
          lede={t("Every plugin installed in this workspace. Only switched-on plugins reach the assistant's prompt.")}
          updatePort={agentPluginInstallPort}
          uninstallNoteId={uninstallNoteId}
          onRequestUninstall={onRequestUninstall}
          uninstallingId={uninstallingId}
          uninstallError={uninstallError}
          stateControlFor={(plugin) => ({ kind: "toggle", onToggleEnabled: () => onRequestToggleEnabled(plugin) })}
        />
      ),
    };
}

function addAgentPluginsTab(required: Parameters<typeof agentPluginsTabs>[0], _optional = {}): SettingsDialogTab {
  const { props, controller, installController } = required;
  const { AddAgentPluginPanel } = props.kit;
  const { t } = controller;
  return {
      id: "add",
      ...optionalNavHint({ value: addPluginTabSoonTag({ locale: controller.locale, translateAdminNavLabel: props.deps.translateAdminNavLabel }) }),
      label: t("Add a plugin"),
      icon: <UploadIcon />,
      title: t("Agent Plugins"),
      subtitle: t("Install a package you already have."),
      panel: <AddAgentPluginPanel controller={installController} />,
    };
}

function marketplaceAgentPluginsTab(required: Parameters<typeof agentPluginsTabs>[0], _optional = {}): SettingsDialogTab {
  const { props, controller } = required;
  const { deps } = props;
  const { t, locale, onInstalled } = controller;
  const { translateAdminNavLabel, marketplace } = deps;
  return {
      id: "marketplace",
      label: t("Marketplace"),
      ...optionalNavHint({ value: marketplaceTabSoonTag({ locale, translateAdminNavLabel }, { enabled: marketplace === undefined }) }),
      icon: <MarketplaceIcon />,
      title: t("Agent Plugin Marketplace"),
      subtitle: marketplace ? t("Browse portable Agent Plugins.") : t("A future place to discover portable Agent Plugins."),
      panel: marketplace
        ? <AgentPluginMarketplace t={t} onInstalled={onInstalled} port={marketplace} installer={required.agentPluginInstallPort} />
        : <MarketplacePanel t={t} deps={deps} />,
    };
}

/** Omit the hint when a flag disables it, preserving exact optional props. */
function optionalNavHint({ value }: { value: string | undefined }, _options = {}): { navHint?: string } {
  return value === undefined ? {} : { navHint: value };
}
