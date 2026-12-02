import type { ProvidersProps } from "./Providers.js";

type TabBodyProps = {
  kit: Pick<ProvidersProps["kit"], "ExternalMcpSettingsPanel" | "AlwaysAllowPanel" | "McpServer" | "Webhooks" | "ComingSoonPanel">;
  deps: Pick<ProvidersProps["deps"], "tIntegrations" | "restartLabel">;
  hooks: Pick<ProvidersProps["hooks"], "useIntegrationsHook">;
  p: ReturnType<ProvidersProps["hooks"]["useProvidersHook"]>;
  locale: string;
  activeTabId: string;
};

export function ProvidersTabBody({ p, locale, activeTabId, kit, deps, hooks }: TabBodyProps, _optional = {}) {
  const { ExternalMcpSettingsPanel, AlwaysAllowPanel, McpServer, Webhooks, ComingSoonPanel } = kit;
  const { tIntegrations } = deps;
  // Saved configuration takes effect at restart, when the admitted tool set is rebuilt.
  if (activeTabId === "external-mcp") return (
    <ExternalMcpSettingsPanel
      dependencies={p.externalMcp.dependencies}
      showTitle={false}
      saveStatusLabel={p.externalMcp.restartRequired ? deps.restartLabel({ locale }) : undefined}
    />
  );
  if (activeTabId === "always-allow") return <AlwaysAllowPanel />;
  if (activeTabId === "mcp-server") return (
    // Owner-approved previews stay visible and inert until their real ports are wired.
    <ComingSoonPanel
      key="mcp-server"
      label={tIntegrations({ locale, key: "Coming soon" })}
      note={tIntegrations({ locale, key: "Nothing below is connected to anything yet." })}
    >
      <McpServer />
    </ComingSoonPanel>
  );
  if (activeTabId === "webhooks") return (
    <ComingSoonPanel
      key="webhooks"
      label={tIntegrations({ locale, key: "Coming soon" })}
      note={tIntegrations({ locale, key: "Webhooks can't fire yet — nothing here is wired up." })}
    >
      <Webhooks useIntegrationsHook={hooks.useIntegrationsHook} />
    </ComingSoonPanel>
  );
  return null;
}
