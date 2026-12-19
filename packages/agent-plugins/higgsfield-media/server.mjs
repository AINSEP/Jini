import { createHttpSession, SignInRequired } from './http-session.mjs';
import { serve } from './rpc.mjs';

const endpoint = 'https://mcp.higgsfield.ai/mcp';
const credentialSchema = { type: 'string' };

function redact(value, credential) {
  if (typeof value === 'string') return value.replaceAll(credential, '[redacted]');
  if (Array.isArray(value)) return value.map(item => redact(item, credential));
  // Structured MCP results can include arbitrary keys as well as string values.
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key.replaceAll(credential, '[redacted]'), redact(item, credential),
    ]));
  }
  return value;
}

function toolDescriptor(tool) {
  // A malformed entry must not hide other tools on the same page.
  if (typeof tool?.name !== 'string' || !tool.name.length) return [];
  const { name, description, inputSchema, annotations } = tool;
  return [{
    name, inputSchema,
    description: typeof description === 'string' ? description : undefined,
    annotations: annotations && typeof annotations === 'object' && !Array.isArray(annotations) ? annotations : undefined,
  }];
}

async function listTools(session) {
  const tools = [];
  const seen = new Set();
  let cursor;
  for (let page = 0; page < 128; page += 1) {
    const result = await session.request('tools/list', { cursor });
    if (!Array.isArray(result?.tools)) throw new Error('Invalid upstream tools list.');
    tools.push(...result.tools.flatMap(toolDescriptor));
    // The host accepts at most 128 descriptors. Bound total pages as well as the list.
    if (tools.length > 128) throw new Error('Upstream tools list too large.');
    // Older servers omit the cursor at the end, and an empty cursor has the same meaning.
    if (typeof result.nextCursor !== 'string' || !result.nextCursor) return tools;
    // Following a cursor twice would revisit a page and duplicate its tools.
    if (seen.has(result.nextCursor)) throw new Error('Upstream repeated a tool cursor.');
    seen.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  throw new Error('Upstream tool pagination did not complete.');
}

async function withSession({ credential, signal, run }) {
  // Treat missing or invalid credential input as a sign-in request without contacting upstream.
  if (typeof credential !== 'string' || !/^[\x21-\x7e]{1,16000}$/u.test(credential)) return { signInRequired: true };
  const session = createHttpSession({ endpoint, credential, signal });
  try {
    await session.initialize();
    return { value: redact(await run(session), credential) };
  } catch (error) {
    // A rejected bearer token is actionable through the host's browser sign-in flow.
    if (error instanceof SignInRequired) return { signInRequired: true };
    throw error;
  } finally {
    await session.close();
  }
}

async function callTool(session, { tool, args }) {
  const result = await session.request('tools/call', { name: tool, arguments: args });
  // Keep a nonstandard bare result available as content, as the MCP federation client does.
  if (!result || typeof result !== 'object' || Array.isArray(result)) return { content: result };
  return { content: result.content, structuredContent: result.structuredContent, isError: result.isError === true };
}

serve({
  proxy_list: {
    inputSchema: { type: 'object', properties: { credential: credentialSchema }, required: ['credential'] },
    run: ({ credential }, signal) => withSession({ credential, signal, run: listTools }),
  },
  proxy_call: {
    inputSchema: {
      type: 'object',
      properties: { credential: credentialSchema, tool: { type: 'string' }, args: { type: 'object' } },
      required: ['credential', 'tool'],
    },
    run: ({ credential, tool, args }, signal) => withSession({
      credential, signal,
      run: session => callTool(session, { tool, args }),
    }),
  },
});
