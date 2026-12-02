import type { ComponentProps, ComponentType } from "react";
import type { AgentPluginsProps } from "./AgentPlugins.js";
import { PluginRulesProvider } from "./rules-context.js";
import { AgentPluginDisableConfirmDialog } from "./AgentPluginDisableConfirmDialog.js";
import { AddAgentPluginPanel } from "./AddAgentPluginPanel.js";
import { AgentPluginRow } from "./AgentPluginRow.js";
import { AgentPluginManageButton } from "./AgentPluginManageButton.js";
import { AgentPluginUpdateSlot } from "./AgentPluginUpdateControl.js";
import { AgentPluginMemoryPanel } from "./AgentPluginMemoryPanel.js";
import { AgentPluginMaturity } from "./AgentPluginMaturity.js";
import { PackageFilesModal } from "./PackageFilesModal.js";
import { AgentPluginSurfaceFrame } from "./AgentPluginSurfaceFrame.js";
import { useAgentPluginConfirmation } from "./AgentPlugins.hooks.js";
import { useAgentPluginTab } from "./hooks/use-agent-plugin-tab.hooks.js";
import { useAgentPluginInstall } from "./hooks/use-agent-plugin-install.hooks.js";
import { useAgentPluginUpdate } from "./hooks/use-agent-plugin-update.hooks.js";
import { useAgentPluginDetailsView } from "./hooks/use-agent-plugin-details-modal.hooks.js";
import { useAgentPluginSurfaces } from "./hooks/use-agent-plugin-surfaces.hooks.js";

const detailsKit = { AgentPluginMemoryPanel, AgentPluginMaturity, PackageFilesModal, AgentPluginSurfaceFrame };
type DetailsProps = ComponentProps<AgentPluginsProps["kit"]["AgentPluginDetailsModal"]> & {
  kit: typeof detailsKit;
  useHostAdminSurfaceFrame: ComponentProps<typeof AgentPluginSurfaceFrame>["useAdminSurfaceFrame"];
  surfacesPort: AgentPluginsProps["deps"]["defaultAgentPluginSurfacesPort"];
};
export interface AgentPluginsBinding {
  hooks: Pick<AgentPluginsProps["hooks"], "useAdminThemeBoundaryHook" | "useAgentPluginsHook" | "useDetails" | "useAgentPluginMemoryHook">;
  deps: Omit<AgentPluginsProps["deps"], "agentPluginDisplayName" | "updatableAgentPluginDigest">;
  DetailsModal: ComponentType<DetailsProps>;
  useHostAdminSurfaceFrame: DetailsProps["useHostAdminSurfaceFrame"];
}

/** Assemble this package's screen pieces; the host supplies other packages, ports, theme and copy. */
export function createAgentPluginsBinding({ hooks, deps, DetailsModal, useHostAdminSurfaceFrame }: AgentPluginsBinding, _optional = {}): Pick<AgentPluginsProps, "hooks" | "kit" | "deps"> {
  return {
    kit: {
      PluginRulesProvider, AgentPluginDisableConfirmDialog, AddAgentPluginPanel,
      AgentPluginRow, AgentPluginManageButton, AgentPluginUpdateSlot,
      AgentPluginDetailsModal: (props) => <DetailsModal {...props} kit={detailsKit}
        useHostAdminSurfaceFrame={useHostAdminSurfaceFrame} surfacesPort={deps.defaultAgentPluginSurfacesPort} />,
    },
    hooks: {
      ...hooks, useAgentPluginTabHook: useAgentPluginTab, useAgentPluginInstallHook: useAgentPluginInstall,
      useAgentPluginConfirmationHook: useAgentPluginConfirmation, useAgentPluginUpdateHook: useAgentPluginUpdate,
      useAgentPluginDetailsViewHook: useAgentPluginDetailsView, useAgentPluginSurfacesHook: useAgentPluginSurfaces,
    },
    deps: { ...deps, agentPluginDisplayName: deps.pluginRules.agentPluginDisplayName,
      updatableAgentPluginDigest: deps.pluginRules.updatableAgentPluginDigest },
  };
}
