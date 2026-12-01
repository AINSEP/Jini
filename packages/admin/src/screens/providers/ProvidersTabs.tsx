import type { TabBarTab } from "../../react/kit.js";
import type { ProvidersProps } from "./Providers.js";

function TabIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
      {children}
    </svg>
  );
}

export function providersTabs({ locale, deps }: { locale: string; deps: ProvidersProps["deps"] }, _optional = {}): TabBarTab[] {
  const { t, tIntegrations } = deps;
  return [
    {
      id: "external-mcp", label: t({ locale, key: "External MCP" }),
      icon: <TabIcon>
        <path d="M6 3v4M12 3v4M4.5 7h9v2a4.5 4.5 0 0 1-9 0z" />
        <path d="M9 13.5V16" />
      </TabIcon>,
      handle: "providers-tab-external-mcp",
      handleLabel: "Switch to the External MCP tab — MCP tool servers this install connects out to",
    },
    {
      id: "always-allow", label: t({ locale, key: "Always allow" }),
      icon: <TabIcon>
        <path d="M9 2.5l5.5 2v4.2c0 3.3-2.3 5.9-5.5 6.8-3.2-.9-5.5-3.5-5.5-6.8V4.5z" />
        <path d="M6.5 9l1.8 1.8L11.5 7.5" />
      </TabIcon>,
      handle: "providers-tab-always-allow",
      handleLabel: "Switch to the Always allow tab — external tools that run without asking, each with a Revoke button",
    },
    {
      id: "mcp-server", label: tIntegrations({ locale, key: "MCP Server" }),
      tag: tIntegrations({ locale, key: "Soon" }),
      icon: <TabIcon>
        <path d="M4 6.5h10M4 11.5h10" />
        <circle cx="6.5" cy="6.5" r="1.5" /><circle cx="11.5" cy="11.5" r="1.5" />
      </TabIcon>,
      handle: "providers-tab-mcp-server", handleLabel: deps.mcpServerHandleLabel,
    },
    {
      id: "webhooks", label: tIntegrations({ locale, key: "Webhooks" }),
      tag: tIntegrations({ locale, key: "Soon" }),
      icon: <TabIcon><path d="M6 6l-3 3 3 3M12 6l3 3-3 3M10 4l-2 10" /></TabIcon>,
      handle: "providers-tab-webhooks",
      handleLabel: "Switch to the Webhooks tab — outbound webhooks this site sends when its content changes (soon)",
    },
  ];
}
