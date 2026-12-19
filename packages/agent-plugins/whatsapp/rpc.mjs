import { channelTools } from './tools.mjs';

// Only the host can select the runtime used by a detached connector archive.
const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
const { createMcpToolServer } = await import(moduleUrl);

const tools = channelTools(process.env);
// The server only needs the captured grant. Keep secrets out of later process environments.
delete process.env.JINI_WHATSAPP_CREDENTIAL;
delete process.env.JINI_WHATSAPP_APPROVED_TOOL;

await createMcpToolServer({
  name: 'whatsapp',
  version: '1.0.0',
  resolveBaseUrl: () => 'https://graph.facebook.com',
  tools,
}, { resultPaging: false }).run({});
