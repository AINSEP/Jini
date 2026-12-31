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

// A host that can hand over files by ID names a module exporting a `files` port.
const filesUrl = process.env.JINI_GMAIL_FILES_MODULE;
if (filesUrl && !filesUrl.startsWith('file:')) throw new Error('The files module must be a file URL.');
const files = filesUrl ? (await import(filesUrl)).files : undefined;

// A host may set its own file limits; unset keeps the plugin's.
const limit = value => (/^[1-9][0-9]*$/.test(value ?? '') ? Number(value) : undefined);

const tools = createMailboxTools({
  accessToken,
  files,
  maxAttachmentBytes: limit(process.env.JINI_GMAIL_MAX_ATTACHMENT_BYTES),
  maxDraftFiles: limit(process.env.JINI_GMAIL_MAX_DRAFT_FILES),
  authorizeWrite(name) {
    // A scoped approval only authorizes the matching tool once in this process.
    if (name !== approvedTool) return false;
    approvedTool = undefined;
    return true;
  },
});

await createMcpToolServer({ name: manifest.name, version: manifest.version, tools,
  resolveBaseUrl: () => 'https://gmail.googleapis.com' }, { resultPaging: false }).run({});
