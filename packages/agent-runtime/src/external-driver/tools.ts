import { randomUUID } from 'node:crypto';
import type { ExternalDriverPort } from '@jini-ai/core/contracts/agents';

export type Turn = Parameters<ExternalDriverPort['run']>[0];
export interface Call { name: string; input: Record<string, unknown> }

// These messages are generated locally before a request, so the caller can safely correct its input.
const discoveryInputMessages = {
  invalidId: 'Invalid tool id',
  id: 'Expected one value for id',
  query: 'Expected search query',
  limit: 'Expected one value for limit',
} as const;

class DiscoveryInputError extends Error {
  readonly code = 'INVALID_TOOL_INPUT';

  constructor(readonly issue: keyof typeof discoveryInputMessages) {
    super(discoveryInputMessages[issue]);
  }
}

const search = {
  id: 'search_tools', description:
    'Find available daemon tools matching a search query. Use describe_tool with a hit id for its schema.\n' +
    'Use when: You need to discover which tools exist on the connected daemon before inspecting a tool schema with describe_tool or invoking it.\n' +
    "Don't use when: You already know the exact tool id and need its input schema — call describe_tool instead, or invoke the tool directly once you have its schema.\n" +
    'Arguments: query is a required search string. An optional numeric limit (or max_results) is forwarded to the daemon when supplied.\n' +
    'Returns: The daemon /api/tools/search JSON response listing matching tool hits (pass a hit id to describe_tool), or { isError: true, status, error } on HTTP error.\n' +
    'Side effects: None — read-only HTTP GET to the loopback daemon /api/tools/search endpoint.\n' +
    'Fails when: Missing or non-string query returns INVALID_TOOL_INPUT; an aborted turn rethrows the abort reason; HTTP non-2xx returns { isError: true, status, error }.\n' +
    'Keywords: search tools, find tool, discover commands, available actions\n' +
    'Example requests: "Find tools for managing settings.", "Search available tools to inspect calendar events."',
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
  if (typeof id !== 'string' || !id || id === '.' || id === '..') throw new DiscoveryInputError('invalidId');
  // In Unicode mode this matches only unpaired surrogates, which encodeURIComponent rejects.
  if (/[\uD800-\uDFFF]/u.test(id)) throw new DiscoveryInputError('invalidId');
  return request('/api/tools/' + encodeURIComponent(id));
}

/** Read an argument under its own name or another spelling the tool server also accepts; two different values are refused. */
function argument(input: Record<string, unknown>, names: readonly ['id' | 'limit', ...string[]]): unknown {
  const values = [...new Set(names.map(name => input[name]).filter(value => value !== undefined))];
  if (values.length > 1) throw new DiscoveryInputError(names[0]);
  return values[0];
}

function invoke(request: Request, runId: string, { name, input }: Call): Promise<unknown> {
  if (name === 'describe_tool') return describe(request, argument(input, ['id', 'toolId', 'tool_id', 'name']));
  if (name === 'search_tools') {
    if (typeof input.query !== 'string') throw new DiscoveryInputError('query');
    const params = new URLSearchParams({ q: input.query });
    const limit = argument(input, ['limit', 'max_results']);
    // Models also send the number as text, which the tool server reads as the number it spells.
    if (typeof limit === 'number' || (typeof limit === 'string' && /^(?:0|[1-9]\d{0,14})$/u.test(limit))) params.set('limit', String(limit));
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
      catch (error) {
        turn.signal.throwIfAborted();
        if (error instanceof DiscoveryInputError) return { isError: true, code: error.code, error: discoveryInputMessages[error.issue] };
        return { isError: true, error: 'No confirmed result. Verify state before retrying.' };
      }
    },
  };
}
