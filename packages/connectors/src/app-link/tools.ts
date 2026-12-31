import type { ToolDescriptor } from '@jini-ai/core';
import { createMcpHttpHandler, createNodeMcpHttpHandler } from '@jini-ai/mcp';
import { connectMcpHttpSession, createFetchMcpHttpExchange, defaultFederationMessages,
  federatedToolApprovalFingerprint, type McpSessionPort, type RemoteToolDescriptor } from '@jini-ai/mcp/federation';
import { fetchWithTimeout } from '@jini-ai/platform';
import { endpoint, host } from './http.js';
import type { Registry } from './records.js';
import type { PairStore } from './vault.js';

export type SharedTool = Pick<ToolDescriptor, 'id' | 'description' | 'metadata'> & {
  inputSchema: Record<string, unknown>;
  requiresConfirmation: boolean;
  call(request: { input?: unknown; signal?: AbortSignal }): Promise<string>;
};

export function toolServer(id: string, tools: readonly SharedTool[]) {
  const handlers = new Map<string, SharedTool['call']>();
  const providerTools = tools.map(({ id, description, inputSchema, requiresConfirmation, metadata, call }) => {
    const approval = metadata?.approval;
    if (requiresConfirmation !== false || approval?.rule || (approval && approval.confirmation !== 'direct')) {
      throw new Error('Cannot share tool requiring approval: ' + id);
    }
    if (handlers.has(id)) throw new Error('Duplicate shared tool: ' + id);
    handlers.set(id, call);
    return { id, description: description ?? '', inputSchema: structuredClone(inputSchema) };
  });
  return createNodeMcpHttpHandler(createMcpHttpHandler({
    providerTools,
    async call({ name, ...request }) {
      const run = handlers.get(name);
      if (!run) throw new Error('Unknown shared tool');
      return { content: [{ type: 'text', text: await run(request) }] };
    },
  }, { serverName: id, resolveContext: () => ({}) }), { bodyLimit: 1_000_000 });
}

function fingerprint(connectionId: string, tool: RemoteToolDescriptor) {
  return federatedToolApprovalFingerprint({ fingerprintDomain: 'app-link', identity: {
    connectionId, remoteName: tool.name, description: tool.description ?? '', origin: undefined,
    declaredAnnotations: tool.annotations, inputSchema: tool.inputSchema as Record<string, unknown>,
  } });
}

export function toolSession(id: string, peer: string, records: Registry, store: PairStore): McpSessionPort {
  const pins = new Map<string, string>();
  const timeoutMs = 30000;
  const exchange = createFetchMcpHttpExchange({ fetch: (url, init) =>
    fetchWithTimeout({ url: String(url), timeoutMs }, { init: { ...init, redirect: 'error' } }) });
  const sessions = new Set<McpSessionPort>();
  let closed = false;

  async function run<T>(action: (session: McpSessionPort) => Promise<T>) {
    if (closed) throw new Error('Session closed');
    const { port, instance } = endpoint(records, peer);
    const { grant } = await store.load(peer);
    if (!grant?.tools) throw new Error('Tool sharing is off');
    const spec = { url: 'http://' + host + ':' + port + '/mcp', headers: { 'x-app-id': id, 'x-app-instance': instance } };
    const session = await connectMcpHttpSession({ spec, exchange, requestTimeoutMs: timeoutMs,
      clientInfo: { name: id, version: '1' }, messages: defaultFederationMessages, bearerToken: () => grant.key });
    sessions.add(session);
    try {
      if (closed) throw new Error('Session closed');
      return await action(session);
    } finally {
      sessions.delete(session);
      await session.close({});
    }
  }

  return {
    listTools: options => run(async session => {
      const tools = await session.listTools(options);
      pins.clear();
      for (const tool of tools) pins.set(tool.name, fingerprint(peer, tool));
      return tools;
    }),
    callTool: (request, options) => run(async session => {
      const pin = pins.get(request.name);
      const tool = (await session.listTools(options)).find(row => row.name === request.name);
      if (!tool || pin !== fingerprint(peer, tool)) throw new Error('This tool changed. Refresh the tool list.');
      return session.callTool(request, options);
    }),
    async close() {
      closed = true;
      await Promise.all(Array.from(sessions, session => session.close({})));
    },
  };
}
