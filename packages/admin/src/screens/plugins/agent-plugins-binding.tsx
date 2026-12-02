import type { ComponentProps, ComponentType } from "react";
import type { AgentPluginsProps } from "./AgentPlugins.js";
import { PluginRulesProvider } from "./rules-context.js";
import { AgentPluginDisableConfirmDialog } from "./AgentPluginDisableConfirmDialog.js";
import { AddAgentPluginPanel } from "./AddAgentPluginPanel.js";
import { AgentPluginRow } from "./AgentPluginRow.js";
import { AgentPluginManageButton } from "./AgentPluginManageButton.js";
import { AgentPluginUpdateSlot } from "./AgentPluginUpdateControl.js";
import type { AgentPluginMemoryPanel } from "./AgentPluginMemoryPanel.js";
import { AgentPluginMaturity } from "./AgentPluginMaturity.js";
import { PackageFilesModal } from "./PackageFilesModal.js";
import { AgentPluginSurfaceFrame } from "./AgentPluginSurfaceFrame.js";
import { useAgentPluginInstall } from "./hooks/use-agent-plugin-install.hooks.js";
import { useAgentPluginUpdate } from "./hooks/use-agent-plugin-update.hooks.js";
import { useAgentPluginDetailsView } from "./hooks/use-agent-plugin-details-modal.hooks.js";
import { useAgentPluginSurfaces } from "./hooks/use-agent-plugin-surfaces.hooks.js";

const detailsKit = { AgentPluginMaturity, PackageFilesModal, AgentPluginSurfaceFrame };
type DetailsProps = ComponentProps<AgentPluginsProps["kit"]["AgentPluginDetailsModal"]> & {
  kit: typeof detailsKit & { AgentPluginMemoryPanel: typeof AgentPluginMemoryPanel };
  useHostAdminSurfaceFrame: ComponentProps<typeof AgentPluginSurfaceFrame>["useAdminSurfaceFrame"];
  surfacesPort: AgentPluginsProps["deps"]["defaultAgentPluginSurfacesPort"];
};
export interface AgentPluginsBinding {
  hooks: Pick<AgentPluginsProps["hooks"], "useAdminThemeBoundaryHook" | "useAgentPluginsHook" | "useDetails" | "useAgentPluginMemoryHook" | "useAgentPluginConfirmationHook" | "useAgentPluginTabHook">;
  kit: Pick<DetailsProps["kit"], "AgentPluginMemoryPanel">;
  deps: Omit<AgentPluginsProps["deps"], "agentPluginDisplayName" | "updatableAgentPluginDigest">;
  DetailsModal: ComponentType<DetailsProps>;
  useHostAdminSurfaceFrame: DetailsProps["useHostAdminSurfaceFrame"];
}

/** Assemble screen pieces while the host chooses the memory pane, tab and confirmation hooks. */
export function createAgentPluginsBinding({ hooks, kit, deps, DetailsModal, useHostAdminSurfaceFrame }: AgentPluginsBinding, _optional = {}): Pick<AgentPluginsProps, "hooks" | "kit" | "deps"> {
  return {
    kit: {
      PluginRulesProvider, AgentPluginDisableConfirmDialog, AddAgentPluginPanel,
      AgentPluginRow, AgentPluginManageButton, AgentPluginUpdateSlot,
      AgentPluginDetailsModal: (props) => <DetailsModal {...props} kit={{ ...detailsKit, ...kit }}
        useHostAdminSurfaceFrame={useHostAdminSurfaceFrame} surfacesPort={deps.defaultAgentPluginSurfacesPort} />,
    },
    hooks: {
      ...hooks, useAgentPluginInstallHook: useAgentPluginInstall, useAgentPluginUpdateHook: useAgentPluginUpdate,
      useAgentPluginDetailsViewHook: useAgentPluginDetailsView, useAgentPluginSurfacesHook: useAgentPluginSurfaces,
    },
    deps: { ...deps, agentPluginDisplayName: deps.pluginRules.agentPluginDisplayName,
      updatableAgentPluginDigest: deps.pluginRules.updatableAgentPluginDigest },
  };
}
