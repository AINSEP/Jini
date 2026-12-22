import type { TabBarTab } from "../../react/kit.js";
import type { ProvidersProps } from "./Providers.js";

function TabIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
      {children}
    </svg>
  );
}

/** What a tab is given to label and render itself. */
export interface ProvidersTabContext {
  locale: string;
  kit: ProvidersProps["kit"];
  deps: ProvidersProps["deps"];
  /** A tab calls these from its own body, so a tab the host leaves out runs no hook and no request. */
  hooks: Pick<ProvidersProps["hooks"], "useProvidersHook" | "useIntegrationsHook">;
}

type TabText = string | ((context: ProvidersTabContext) => string);

/** One Integrations tab. A host may spread, reorder, drop or add to `defaultProvidersTabs`. */
export interface ProvidersTab {
  id: string;
  label: TabText;
  tag?: TabText;
  icon?: React.ReactNode;
  handle?: string;
  handleLabel?: TabText;
  render: (context: ProvidersTabContext) => React.ReactNode;
}

function tabText(text: TabText, context: ProvidersTabContext): string {
  return typeof text === "function" ? text(context) : text;
}

export function providersTabBarTab(tab: ProvidersTab, context: ProvidersTabContext): TabBarTab {
  return {
    id: tab.id,
    label: tabText(tab.label, context),
    ...(tab.tag === undefined ? {} : { tag: tabText(tab.tag, context) }),
    ...(tab.icon === undefined ? {} : { icon: tab.icon }),
    ...(tab.handle === undefined ? {} : { handle: tab.handle }),
    ...(tab.handleLabel === undefined ? {} : { handleLabel: tabText(tab.handleLabel, context) }),
  };
}

const soon: TabText = ({ deps, locale }) => deps.tIntegrations({ locale, key: "Soon" });

function ExternalMcpTabBody({ kit: { ExternalMcpSettingsPanel }, deps, locale, hooks: { useProvidersHook } }: ProvidersTabContext) {
  const { externalMcp } = useProvidersHook();
  return (
    <ExternalMcpSettingsPanel
      dependencies={externalMcp.dependencies}
      showTitle={false}
      saveStatusLabel={externalMcp.restartRequired ? deps.restartLabel({ locale }) : undefined}
    />
  );
}

export const externalMcpProvidersTab: ProvidersTab = {
  id: "external-mcp",
  label: ({ deps, locale }) => deps.t({ locale, key: "External MCP" }),
  icon: <TabIcon>
    <path d="M6 3v4M12 3v4M4.5 7h9v2a4.5 4.5 0 0 1-9 0z" />
    <path d="M9 13.5V16" />
  </TabIcon>,
  handle: "providers-tab-external-mcp",
  handleLabel: "Switch to the External MCP tab — MCP tool servers this install connects out to",
  // Saved configuration takes effect at restart, when the admitted tool set is rebuilt.
  render: (context) => <ExternalMcpTabBody {...context} />,
};

export const alwaysAllowProvidersTab: ProvidersTab = {
  id: "always-allow",
  label: ({ deps, locale }) => deps.t({ locale, key: "Always allow" }),
  icon: <TabIcon>
    <path d="M9 2.5l5.5 2v4.2c0 3.3-2.3 5.9-5.5 6.8-3.2-.9-5.5-3.5-5.5-6.8V4.5z" />
    <path d="M6.5 9l1.8 1.8L11.5 7.5" />
  </TabIcon>,
  handle: "providers-tab-always-allow",
  handleLabel: "Switch to the Always allow tab — external tools that run without asking, each with a Revoke button",
  render: ({ kit: { AlwaysAllowPanel } }) => <AlwaysAllowPanel />,
};

export const mcpServerProvidersTab: ProvidersTab = {
  id: "mcp-server",
  label: ({ deps, locale }) => deps.tIntegrations({ locale, key: "MCP Server" }),
  tag: soon,
  icon: <TabIcon>
    <path d="M4 6.5h10M4 11.5h10" />
    <circle cx="6.5" cy="6.5" r="1.5" /><circle cx="11.5" cy="11.5" r="1.5" />
  </TabIcon>,
  handle: "providers-tab-mcp-server",
  handleLabel: ({ deps }) => deps.mcpServerHandleLabel,
  // Owner-approved previews stay visible and inert until their real ports are wired.
  render: ({ kit: { ComingSoonPanel, McpServer }, deps: { tIntegrations }, locale }) => (
    <ComingSoonPanel
      key="mcp-server"
      label={tIntegrations({ locale, key: "Coming soon" })}
      note={tIntegrations({ locale, key: "Nothing below is connected to anything yet." })}
    >
      <McpServer />
    </ComingSoonPanel>
  ),
};

export const webhooksProvidersTab: ProvidersTab = {
  id: "webhooks",
  label: ({ deps, locale }) => deps.tIntegrations({ locale, key: "Webhooks" }),
  tag: soon,
  icon: <TabIcon><path d="M6 6l-3 3 3 3M12 6l3 3-3 3M10 4l-2 10" /></TabIcon>,
  handle: "providers-tab-webhooks",
  handleLabel: "Switch to the Webhooks tab — outbound webhooks this site sends when its content changes (soon)",
  render: ({ kit: { ComingSoonPanel, Webhooks }, deps: { tIntegrations }, hooks, locale }) => (
    <ComingSoonPanel
      key="webhooks"
      label={tIntegrations({ locale, key: "Coming soon" })}
      note={tIntegrations({ locale, key: "Webhooks can't fire yet — nothing here is wired up." })}
    >
      <Webhooks useIntegrationsHook={hooks.useIntegrationsHook} />
    </ComingSoonPanel>
  ),
};

/** Order: External MCP first, then Always allow (it lists that tab's servers' tools), then MCP Server
 *  and Webhooks. The first tab is shown for an absent or unknown tab id. */
export const defaultProvidersTabs: readonly ProvidersTab[] = [
  externalMcpProvidersTab,
  alwaysAllowProvidersTab,
  mcpServerProvidersTab,
  webhooksProvidersTab,
];
