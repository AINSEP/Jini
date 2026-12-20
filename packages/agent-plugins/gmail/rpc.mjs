import manifest from './plugin.json' with { type: 'json' };
import { createMailboxTools } from './tools.mjs';

// Resolve the MCP runtime installed by the host, including detached plugin archives.
const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
const { createMcpToolServer } = await import(moduleUrl);

const accessToken = process.env.JINI_GMAIL_ACCESS_TOKEN;
let approvedTool = process.env.JINI_GMAIL_APPROVED_TOOL;
delete process.env.JINI_GMAIL_ACCESS_TOKEN;
delete process.env.JINI_GMAIL_APPROVED_TOOL;

const tools = createMailboxTools({
  accessToken,
  authorizeWrite(name) {
    // A scoped approval only authorizes the matching tool once in this process.
    if (name !== approvedTool) return false;
    approvedTool = undefined;
    return true;
  },
});

await createMcpToolServer({ name: manifest.name, version: manifest.version, tools,
  resolveBaseUrl: () => 'https://gmail.googleapis.com' }, { resultPaging: false }).run({});
