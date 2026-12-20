import { randomUUID } from 'node:crypto';
import type { ExternalDriverPort } from '@jini-ai/core/contracts/agents';

export type Turn = Parameters<ExternalDriverPort['run']>[0];
export interface Call { name: string; input: Record<string, unknown> }

const search = {
  id: 'search_tools', description: 'Find available tools. Use describe_tool with a hit id for its schema.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};

function callbackOrigin(raw: string): string {
  const url = new URL(raw);
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new Error('Expected a loopback daemon URL');
  }
  return url.origin;
}

type Request = (path: string, body?: unknown) => Promise<unknown>;

// Use the same run-scoped routes as jini-mcp. In particular, never accept a principal,
// operation binding, tool-use ID, request path or callback token from the driver.
async function requestFor({ bridge, runId, signal }: Turn, fetcher: typeof fetch = fetch): Promise<Request> {
  if (!bridge) throw new Error('No tool bridge');
  const origin = callbackOrigin(bridge.daemonUrl);
  const credential = await bridge.credential?.({ runId });
  if (bridge.credential && !credential) throw new Error('Missing callback credential');
  return async (path, body) => {
    const response = await fetcher(origin + path, {
      signal, redirect: 'error',
      headers: { 'content-type': 'application/json', ...(credential ? { authorization: 'Bearer ' + credential } : {}) },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    const value: unknown = await response.json();
    if (!response.ok) return { isError: true, status: response.status, error: value };
    return value;
  };
}

function describe(request: Request, id: unknown): Promise<unknown> {
  if (typeof id !== 'string' || !id || id === '.' || id === '..') throw new Error('Invalid tool id');
  return request('/api/tools/' + encodeURIComponent(id));
}

function invoke(request: Request, runId: string, { name, input }: Call): Promise<unknown> {
  if (name === 'describe_tool') return describe(request, input.id);
  if (name === 'search_tools') {
    if (typeof input.query !== 'string') throw new Error('Expected search query');
    const params = new URLSearchParams({ q: input.query });
    if (typeof input.limit === 'number') params.set('limit', String(input.limit));
    return request('/api/tools/search?' + params);
  }
  return request('/api/delegated-tool-calls', { runId, toolUseId: randomUUID(), toolId: name, input });
}

export async function runTools(turn: Turn, fetcher?: typeof fetch) {
  if (!turn.bridge) return { catalog: [], call: async (_call: Call) => ({ isError: true, error: 'No tools configured' }) };
  const request = await requestFor(turn, fetcher);
  const ids = turn.bridge.startupToolIds?.({ runId: turn.runId }) ?? [];
  const catalog: unknown[] = [];
  for (const id of new Set(ids)) {
    const entry = await describe(request, id);
    if (entry && typeof entry === 'object' && 'id' in entry && entry.id === id) catalog.push(entry);
  }
  return {
    catalog: catalog.length ? catalog : [search],
    async call(call: Call) {
      turn.signal.throwIfAborted();
      try { return await invoke(request, turn.runId, call); }
      catch {
        turn.signal.throwIfAborted();
        return { isError: true, error: 'No confirmed result. Verify state before retrying.' };
      }
    },
  };
}
