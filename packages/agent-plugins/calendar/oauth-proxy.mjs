import manifest from './plugin.json' with { type: 'json' };
import { calendarOAuthProxyTools } from './providers/remote/oauth-proxy.mjs';

// Resolve the host's MCP runtime when the plugin runs from a detached archive.
const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
const { createMcpToolServer } = await import(moduleUrl);

let approvedTool = process.env.JINI_CALENDAR_APPROVED_TOOL;
delete process.env.JINI_CALENDAR_APPROVED_TOOL;

const tools = calendarOAuthProxyTools({
  takeWriteApproval(name) {
    // Only the host can grant a write, and the grant is bound to one named action.
    if (name !== approvedTool) return false;
    approvedTool = undefined;
    return true;
  },
});

await createMcpToolServer({
  name: 'calendar-oauth-proxy',
  version: manifest.version,
  resolveBaseUrl: () => 'https://www.googleapis.com',
  tools,
}, { resultPaging: false }).run({});
