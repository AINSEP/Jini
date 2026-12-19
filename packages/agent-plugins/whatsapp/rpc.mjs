import { createMcpToolServer } from '@jini-ai/mcp';
import { channelTools } from './tools.mjs';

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
