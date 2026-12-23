import type { ReactNode } from 'react';
import { getAgentModelContext } from '@jini-ai/agentic/dom';
import { ChatSurfacesProvider, type ChatSurfaces } from '@jini-ai/chat/react';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { ChartDrawReportContext } from '@jini-ai/ui/charts/react';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { McpUiHost } from '@jini-ai/ui/mcp-ui';
import { UiKitProvider } from '@jini-ai/ui/react-kit';
import { uiKit } from '@jini-ai/ui-kit/react/ui-binding';

/**
 * The implementations a host binds once per React root. `@jini-ai/chat` and `@jini-ai/ui` only
 * declare these ports: without them `ChatPane` throws while rendering and no page opens.
 */
const CHAT_SURFACES = {
  mcpUi: { Host: McpUiHost },
  interactiveUi: { defaultRegistry: DEFAULT_INTERACTIVE_UI_REGISTRY, DrawReportProvider: ChartDrawReportContext.Provider },
  a2ui: { catalogFromRegistry: buildA2uiCatalogFromRegistry },
  page: { getModelContext: getAgentModelContext },
} satisfies ChatSurfaces;

export function HostProviders({ children }: { children: ReactNode }) {
  return (
    <UiKitProvider kit={uiKit}>
      <ChatSurfacesProvider surfaces={CHAT_SURFACES}>{children}</ChatSurfacesProvider>
    </UiKitProvider>
  );
}
