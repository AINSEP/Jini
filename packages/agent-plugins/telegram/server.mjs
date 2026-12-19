import manifest from './plugin.json' with { type: 'json' };
import { createChannelTools } from './rpc.mjs';

// Only the host can select the runtime used by a detached connector archive.
const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
const { createMcpToolServer } = await import(moduleUrl);

const tools = createChannelTools({
  credential: process.env.JINI_TELEGRAM_BOT_TOKEN,
  approvedTool: process.env.JINI_TELEGRAM_APPROVED_TOOL,
  fetch: globalThis.fetch,
});
// Avoid passing this call's secrets to any later child process.
delete process.env.JINI_TELEGRAM_BOT_TOKEN;
delete process.env.JINI_TELEGRAM_APPROVED_TOOL;

await createMcpToolServer({
  name: manifest.name,
  version: manifest.version,
  tools,
  resolveBaseUrl: () => 'https://api.telegram.org',
}, { resultPaging: false }).run({});
