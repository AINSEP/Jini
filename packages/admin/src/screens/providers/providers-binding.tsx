import type { ComponentProps } from "react";
import { AlwaysAllowPanel } from "./AlwaysAllowPanel.js";
import { alwaysAllowProvidersTab, externalMcpProvidersTab } from "./ProvidersTabs.js";
import { bindProviders } from "./Providers.js";

type ProvidersConfiguration = Parameters<typeof bindProviders>[0];
export interface ProvidersBinding {
  hooks: ProvidersConfiguration["hooks"];
  kit: Omit<ProvidersConfiguration["kit"], "AlwaysAllowPanel">;
  deps: ProvidersConfiguration["deps"];
  useAlwaysAllowHook: ComponentProps<typeof AlwaysAllowPanel>["useAlwaysAllowHook"];
}

/** The host owns tab navigation, theme, source port, webhook renderer and product copy. */
export function createProvidersBinding({ hooks, kit, deps, useAlwaysAllowHook }: ProvidersBinding, _optional = {}): ProvidersConfiguration {
  return { hooks, kit: { ...kit, AlwaysAllowPanel: () => <AlwaysAllowPanel useAlwaysAllowHook={useAlwaysAllowHook} /> },
    deps };
}

/**
 * The External MCP and Always allow bodies as standalone components, so a host can mount them as tabs
 * of another screen (a connectors page, say) and drop them from `tabs` on the Integrations page.
 */
export function bindProvidersPanels(configuration: ProvidersConfiguration, _optional = {}) {
  const Panel = bindProviders(configuration);
  return {
    ExternalMcp: () => <Panel chrome="panel" tabs={[externalMcpProvidersTab]} />,
    AlwaysAllow: () => <Panel chrome="panel" tabs={[alwaysAllowProvidersTab]} />,
  };
}
