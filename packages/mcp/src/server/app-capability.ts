import { isNonArrayRecord } from '@jini-ai/core/records';
import type { McpServerLike, SdkServerOptions } from './adapters/sdk-server.js';
import type { McpResourceDef } from './resource-protocol.js';
import type { McpToolDef } from './tool-protocol.js';

const MCP_APPS_EXTENSION = 'io.modelcontextprotocol/ui';
const MCP_APP_HTML = 'text/html;profile=mcp-app';

/** Check host registrations once so discovery can only link to resources the server can read. */
export function appServerExtension({ tools, resources }: {
  tools: readonly McpToolDef[];
  resources: ReadonlyMap<string, McpResourceDef>;
}): Pick<NonNullable<SdkServerOptions['capabilities']>, 'extensions'> {
  let hasApp = false;
  for (const { name, uiResourceUri } of tools) {
    // Plain tools have no UI resource contract to validate.
    if (uiResourceUri === undefined) continue;
    assertAppResource({ name, uri: uiResourceUri, resources });
    hasApp = true;
  }
  // Plain tool servers have no MCP Apps extension to advertise.
  return hasApp ? { extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_HTML] } } } : {};
}

function assertAppResource({ name, uri, resources }: {
  name: string;
  uri: string;
  resources: ReadonlyMap<string, McpResourceDef>;
}): void {
  const resource = resources.get(uri);
  // The client uses resources/read by URI and selects its renderer by media type.
  if (!/^ui:\/\/[^\s]+$/.test(uri) || resource?.mimeType !== MCP_APP_HTML) {
    throw new Error(`Tool "${name}" needs a registered MCP Apps HTML resource at "${uri}".`);
  }
}

/** The client must advertise the actual MIME type it can display. */
export function clientSupportsMcpApps(server: McpServerLike): boolean {
  const capability = { value: server.getClientCapabilities?.()?.extensions?.[MCP_APPS_EXTENSION] };
  // The SDK accepts arbitrary extension objects. Narrow the peer's setting before inspecting it.
  return isNonArrayRecord(capability)
    && Array.isArray(capability.value.mimeTypes)
    && capability.value.mimeTypes.includes(MCP_APP_HTML);
}
