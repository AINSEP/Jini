import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { isAbsolute } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import { deleteTurn, type NativeDeleteTurn } from '../../native-delete-turn.js';
import { parseSettingsJson } from '../../model-discovery-config-types.js';
import type { NativeOperation } from '../../native-delete-policy.js';
import { OPENCODE_CONFIG_ENV, OPENCODE_DELETE_CREDENTIAL, OPENCODE_DELETE_ENDPOINT } from './constants.js';

function configuredEnvironment(env: NodeJS.ProcessEnv, endpoint: string, credential: string): NodeJS.ProcessEnv {
  const raw = env[OPENCODE_CONFIG_ENV];
  const config = raw ? parseSettingsJson({ raw }) : {};
  if (!config || (config.plugin !== undefined && !Array.isArray(config.plugin))) throw new Error('The OpenCode configuration cannot load the delete approval hook');
  const plugin = new URL('./delete-plugin.js', import.meta.url).href;
  return { ...env, [OPENCODE_CONFIG_ENV]: JSON.stringify({ ...config, plugin: [...(config.plugin ?? []), plugin] }),
    [OPENCODE_DELETE_ENDPOINT]: endpoint, [OPENCODE_DELETE_CREDENTIAL]: credential };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function parseOperation(value: unknown): NativeOperation | undefined {
  const input = record(value);
  if (input.kind === 'shell' && typeof input.command === 'string' && typeof input.cwd === 'string' && isAbsolute(input.cwd)) {
    return { kind: 'shell', command: input.command, cwd: input.cwd };
  }
  if (input.kind === 'native' && input.tool === 'apply_patch' && Array.isArray(input.paths)
    && input.paths.length > 0 && input.paths.every(path => typeof path === 'string' && isAbsolute(path))) {
    return { kind: 'native', tool: 'apply_patch', paths: input.paths };
  }
}

async function readDeleteRequest(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const input = record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  const operation = parseOperation(input.operation);
  if (typeof input.id === 'string' && input.id && operation) return { id: input.id, operation };
}

function authorized(request: IncomingMessage, credential: Buffer) {
  const header = Buffer.from(request.headers.authorization ?? '');
  return header.length === credential.length && timingSafeEqual(header, credential);
}

function emptyResponse(response: ServerResponse, status: number) {
  response.writeHead(status).end();
}

async function decide(request: IncomingMessage, response: ServerResponse, turn: NativeDeleteTurn) {
  const signal = new AbortController();
  response.once('close', () => signal.abort());
  try {
    const call = await readDeleteRequest(request);
    if (!call) return emptyResponse(response, 400);
    const reason = await turn.decide(call.id, call.operation, signal.signal);
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ approved: reason === undefined, reason }));
  } catch {
    if (!response.destroyed) emptyResponse(response, 400);
  }
}

/** Each CLI gets a private endpoint. Only its active owner turn can authorize a delete. */
export function createOpenCodeDeleteHook() {
  const token = randomBytes(32).toString('hex');
  const credential = Buffer.from(`Bearer ${token}`);
  const stopped = new AbortController();
  let active: NativeDeleteTurn | undefined;
  let ready = false;
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || !authorized(request, credential)) return emptyResponse(response, 403);
    if (request.url === '/ready') {
      ready = true;
      return emptyResponse(response, 204);
    }
    if (request.url !== '/delete' || !active) return emptyResponse(response, 409);
    void decide(request, response, active);
  });
  return {
    async prepare(env: NodeJS.ProcessEnv) {
      stopped.signal.throwIfAborted();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening', { signal: stopped.signal });
      const { port } = server.address() as AddressInfo;
      return configuredEnvironment(env, `http://127.0.0.1:${port}`, token);
    },
    begin({ input, staged }: Pick<LiveBinding, 'input' | 'staged'>) {
      active?.end();
      active = deleteTurn(input, staged);
    },
    assertReady() {
      if (!ready) throw new Error('OpenCode did not load its delete approval hook');
    },
    end() {
      active?.end();
      active = undefined;
    },
    async close() {
      stopped.abort();
      active?.end();
      active = undefined;
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
