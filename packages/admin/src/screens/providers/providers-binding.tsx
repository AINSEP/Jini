import type { ComponentProps } from "react";
import { AlwaysAllowPanel } from "./AlwaysAllowPanel.js";
import { navigateProvidersTab } from "./Providers.hooks.js";
import type { bindProviders } from "./Providers.js";

type ProvidersConfiguration = Parameters<typeof bindProviders>[0];
export interface ProvidersBinding {
  hooks: ProvidersConfiguration["hooks"];
  kit: Omit<ProvidersConfiguration["kit"], "AlwaysAllowPanel">;
  deps: Omit<ProvidersConfiguration["deps"], "onTabChange">;
  useAlwaysAllowHook: ComponentProps<typeof AlwaysAllowPanel>["useAlwaysAllowHook"];
}

/** The host owns its theme, source port, webhook renderer and product copy. */
export function createProvidersBinding({ hooks, kit, deps, useAlwaysAllowHook }: ProvidersBinding, _optional = {}): ProvidersConfiguration {
  return { hooks, kit: { ...kit, AlwaysAllowPanel: () => <AlwaysAllowPanel useAlwaysAllowHook={useAlwaysAllowHook} /> },
    deps: { ...deps, onTabChange: navigateProvidersTab } };
}
