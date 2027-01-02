import { filterSubagentTools } from './subagent-tools.js';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentHarnessOptions, AgentHarnessTool } from '../../contracts.js';
import { safeResponse } from '../../transport.js';
import { finalError } from './final-errors.js';
import { scrubValue } from '../../stream-redaction.js';
import { providerSafeToolSchema, withSchemaNote } from '@jini-ai/core/provider-tool-schema';

const providers = {
  openai: { npm: '@ai-sdk/openai-compatible', baseUrl: 'https://api.openai.com/v1', header: 'authorization', path: '/chat/completions' },
  'openai-compatible': { npm: '@ai-sdk/openai-compatible', baseUrl: '', header: 'authorization', path: '/chat/completions' },
  openrouter: { npm: '@openrouter/ai-sdk-provider', baseUrl: 'https://openrouter.ai/api/v1', header: 'authorization', path: '/chat/completions' },
  anthropic: { npm: '@ai-sdk/anthropic', baseUrl: 'https://api.anthropic.com/v1', header: 'x-api-key', path: '/messages' },
  google: { npm: '@ai-sdk/google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', header: 'x-goog-api-key', path: /^\/models\/[^/]+:streamGenerateContent$/u },
} as const;

const invalidProvider = 'A provider, model, API key and valid HTTP endpoint are required.';

function providerEndpoint(base: string, provider: AgentHarnessOptions['provider']) {
  const endpoint = URL.parse(base);
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error(invalidProvider);
  }
  if (endpoint.pathname === '/') {
    if (provider === 'anthropic') endpoint.pathname = '/v1';
    if (provider === 'google') endpoint.pathname = '/v1beta';
  }
  return endpoint;
}

export function relayProvider(options: AgentHarnessOptions) {
  const spec = providers[options.provider];
  if (!spec || !options.apiKey.trim() || !options.model.trim()) throw new Error(invalidProvider);
  const base = (options.baseUrl ?? spec.baseUrl).replace(/(?<!\/)\/+$/u, '');
  const endpoint = providerEndpoint(base, options.provider);
  if (options.provider === 'openai' && base === providers.openai.baseUrl) {
    return { ...spec, endpoint, npm: '@ai-sdk/openai', path: '/responses' };
  }
  return { ...spec, endpoint };
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
}

function sendFailure(res: ServerResponse, error: unknown, signal: AbortSignal) {
  if (res.headersSent || signal.aborted) { res.destroy(); return; }
  const malformed = error instanceof SyntaxError;
  const message = malformed ? 'OpenCode sent invalid relay data.' : 'The relay could not reach the configured provider.';
  sendJson(res, malformed ? 400 : 502, { error: { message } });
}

async function readBody(req: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const buffer of req) parts.push(Buffer.from(buffer));
  return Buffer.concat(parts);
}

interface ToolRequestParams {
  name?: string;
  arguments?: Record<string, unknown>;
  protocolVersion?: string;
}

/** Host tools already have an identity. Only publish their metadata and schema to MCP. */
function projectHostTool({ name, description, parameters }: AgentHarnessTool) {
  const { schema, note } = providerSafeToolSchema({ schema: parameters });
  const metadata = { name, description: withSchemaNote(description, note) };
  return { ...metadata, inputSchema: schema };
}

async function callHostTool(options: AgentHarnessOptions, cwd: string, params: ToolRequestParams | undefined, signal: AbortSignal) {
  const tool = options.tools?.find(candidate => candidate.name === params?.name);
  if (!tool) return { error: { code: -32602, message: 'Unknown host tool' } };
  try {
    const text = await tool.execute(params?.arguments ?? {}, { cwd, signal });
    return { result: { content: [{ type: 'text', text }] } };
  } catch (error) {
    const aborted = signal.aborted || (error instanceof Error && error.name === 'AbortError');
    const text = aborted ? 'The host tool was cancelled.' : 'The host tool could not complete.';
    return { result: { isError: true, content: [{ type: 'text', text }] } };
  }
}

async function toolReply(options: AgentHarnessOptions, cwd: string, input: Buffer, signal: AbortSignal) {
  const request = JSON.parse(input.toString()) as {
    id?: string | number; method: string; params?: ToolRequestParams;
  };
  if (request.id === undefined) return undefined;
  const result = { jsonrpc: '2.0', id: request.id };
  switch (request.method) {
    case 'initialize':
      return { ...result, result: { protocolVersion: request.params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} }, serverInfo: { name: 'jini-host', version: '1' } } };
    case 'tools/list':
      return { ...result, result: { tools: (options.tools ?? []).map(projectHostTool) } };
    case 'tools/call': return { ...result, ...await callHostTool(options, cwd, request.params, signal) };
    case 'ping': return { ...result, result: {} };
    default: return { ...result, error: { code: -32601, message: 'Method not found' } };
  }
}

async function copyBody(body: NonNullable<Response['body']>, res: ServerResponse, signal: AbortSignal) {
  const reader = body.getReader();
  try {
    while (!signal.aborted) {
      const item = await reader.read();
      if (item.done) break;
      if (!res.write(item.value)) await once(res, 'drain', { signal });
    }
  } finally { reader.releaseLock(); }
}

async function streamResponse(res: ServerResponse, response: Response, signal: AbortSignal) {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) await copyBody(response.body, res, signal);
  res.end();
}

function outboundHeaders(req: IncomingMessage, header: string, key: string) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === 'string' && !['x-jini-session', 'host', 'connection', 'content-length', 'authorization', 'x-api-key', 'x-goog-api-key'].includes(name)) {
      headers.set(name, value);
    }
  }
  headers.set(header, header === 'authorization' ? `Bearer ${key}` : key);
  return headers;
}

type RelayProvider = ReturnType<typeof relayProvider>;

/** What the running turn decides for the server. One turn runs at a time on a harness instance. */
interface TurnHooks {
  sessionID: string;
  /** Why the next step must not be requested, if it must not. */
  admit(): Promise<string | undefined>;
  /** Why a tool call must not run, after any card it needs. */
  review(tool: string, args: unknown): Promise<string | undefined>;
  /** By session, the provider's message when its last answer was an error that a retry cannot fix. */
  finalErrors: Map<string, string>;
}

export interface TurnSlot { current?: TurnHooks }

/** The turn a request is a step of. Titles and summaries carry no tools and are not steps of the turn. */
function turnOfStep(body: Buffer, slot: TurnSlot) {
  if (!slot.current) return undefined;
  const { tools } = JSON.parse(body.toString()) as { tools?: unknown[] };
  return tools?.length ? slot.current : undefined;
}

async function noteFinalError(turn: TurnHooks | undefined, sessionID: string | string[] | undefined, response: Response) {
  if (!turn || typeof sessionID !== 'string') return;
  const message = await finalError(response);
  if (message === undefined) turn.finalErrors.delete(sessionID);
  else turn.finalErrors.set(sessionID, message);
}

function relayTarget(spec: RelayProvider, incoming: URL, path: string) {
  if (typeof spec.path === 'string' ? path !== spec.path : !spec.path.test(path)) return undefined;
  const target = new URL(spec.endpoint);
  target.pathname = target.pathname.replace(/\/$/u, '') + path;
  target.search = incoming.search || target.search;
  return target;
}

export async function startRelay(options: AgentHarnessOptions, cwd: string, spec: RelayProvider, fetchProvider = globalThis.fetch,
  slot: TurnSlot = {}) {
  const allowed = options.subagentToolAllowlist && new Set(options.subagentToolAllowlist);
  const childTools = (id: string | string[] | undefined) => slot.current && id === slot.current.sessionID ? undefined : allowed;
  const placeholder = randomUUID();
  const relayAuthorization = spec.header === 'authorization' ? `Bearer ${placeholder}` : placeholder;
  const prefix = '/' + randomUUID();
  const hostToolsPath = prefix + '/tools';
  const reviewPath = prefix + '/review';
  const server = createServer((req, res) => {
    const lifetime = new AbortController();
    res.on('close', () => lifetime.abort());
    void handle(req, res, lifetime.signal).catch(error => sendFailure(res, error, lifetime.signal));
  });
  async function reviewRequest(req: IncomingMessage, res: ServerResponse) {
    const { tool, args, sessionID } = JSON.parse((await readBody(req)).toString()) as { tool: string; args: unknown; sessionID: string };
    const tools = childTools(sessionID);
    if (tools && !tools.has(tool)) {
      sendJson(res, 200, { refusal: 'This tool is unavailable to subagents.' });
      return;
    }
    sendJson(res, 200, { refusal: await slot.current?.review(tool, args) });
  }
  /** The routes OpenCode calls on the host itself, reachable only through the random prefix. */
  async function hostRoute(req: IncomingMessage, res: ServerResponse, path: string, signal: AbortSignal) {
    if (path === reviewPath) {
      await reviewRequest(req, res);
      return true;
    }
    if (path !== hostToolsPath || !options.tools?.length) return false;
    const reply = await toolReply(options, cwd, await readBody(req), signal);
    if (reply) sendJson(res, 200, scrubValue(reply, options.apiKey));
    else res.writeHead(202).end();
    return true;
  }
  async function handle(req: IncomingMessage, res: ServerResponse, signal: AbortSignal) {
    const incoming = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Expected POST' });
      return;
    }
    if (await hostRoute(req, res, incoming.pathname, signal)) return;
    if (!incoming.pathname.startsWith(prefix + '/') || req.headers[spec.header] !== relayAuthorization) {
      sendJson(res, 401, { error: 'Unknown relay request' });
      return;
    }
    const target = relayTarget(spec, incoming, incoming.pathname.slice(prefix.length));
    if (!target) {
      sendJson(res, 404, { error: 'Unknown model endpoint' });
      return;
    }
    const body = await readBody(req);
    const turn = turnOfStep(body, slot);
    const refusal = await turn?.admit();
    if (refusal) {
      sendJson(res, 400, { error: { message: refusal } });
      return;
    }
    const session = req.headers['x-jini-session'];
    const tools = childTools(session);
    const payload = tools ? filterSubagentTools(body, tools) : body;
    const response = safeResponse(await fetchProvider(target, {
      method: 'POST', body: payload, headers: outboundHeaders(req, spec.header, options.apiKey), signal, redirect: 'error',
    }), options.apiKey);
    await noteFinalError(turn, session, response);
    await streamResponse(res, response, signal);
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${prefix}`;
  return {
    config: { npm: spec.npm, baseUrl, placeholder, reviewUrl: baseUrl + '/review', ...(options.tools?.length ? { hostToolsUrl: baseUrl + '/tools' } : {}) },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
