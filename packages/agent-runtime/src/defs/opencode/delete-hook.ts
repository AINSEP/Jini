import { createLaunchTempDirectory } from '@jini-ai/platform/process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import type { LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import { deleteTurn, type NativeDeleteTurn } from '../../native-delete-turn.js';
import { parseSettingsJson } from '../../model-discovery-config-types.js';
import type { NativeOperation } from '../../native-delete-policy.js';
import { OPENCODE_CONFIG_ENV } from './constants.js';
import { holdNativeTools } from './held-tools.js';
import { DELETE_PLUGIN_SOURCE } from './delete-plugin-source.generated.js';

function configuredEnvironment(env: NodeJS.ProcessEnv, plugin: string): NodeJS.ProcessEnv {
  const raw = env[OPENCODE_CONFIG_ENV];
  const config = raw ? parseSettingsJson({ raw }) : {};
  if (!config || (config.plugin !== undefined && !Array.isArray(config.plugin))) throw new Error('The OpenCode configuration cannot load the delete approval hook');
  return { ...env, [OPENCODE_CONFIG_ENV]: JSON.stringify({ ...config, plugin: [...(config.plugin ?? []), plugin] }) };
}

/** OpenCode gets an ordinary local plugin URL. Its private credential stays out of the displayed config.
 * The one staged file holds the whole plugin: the CLI can not read a module from a bundled or archived
 * host. */
async function stageDeletePlugin(endpoint: string, credential: string) {
  const directory = await createLaunchTempDirectory({ prefix: join(tmpdir(), 'jini-opencode-delete-') });
  const entry = join(directory, 'delete-plugin.mjs');
  try {
    const settings = JSON.stringify({ endpoint, credential });
    await writeFile(entry, `const JINI_DELETE_SETTINGS = ${settings};\n${DELETE_PLUGIN_SOURCE}`,
      { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return { directory, url: pathToFileURL(entry).href };
  } catch (error) {
    await Promise.allSettled([rm(directory, { recursive: true, force: true })]);
    throw error;
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && isAbsolute(value);
}

function isAbsolutePathList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isAbsolutePath);
}

function parseOperation(value: unknown): NativeOperation | undefined {
  const input = record(value);
  if (input.kind === 'shell' && typeof input.command === 'string' && isAbsolutePath(input.cwd)) {
    return { kind: 'shell', command: input.command, cwd: input.cwd };
  }
  if (input.kind === 'native' && input.tool === 'apply_patch' && isAbsolutePathList(input.paths)) {
    return { kind: 'native', tool: 'apply_patch', paths: input.paths };
  }
  return undefined;
}

async function readDeleteRequest(request: IncomingMessage): Promise<{ id: string; operation: NativeOperation } | undefined> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const input = record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  const operation = parseOperation(input.operation);
  if (typeof input.id === 'string' && input.id && operation) return { id: input.id, operation };
  return undefined;
}

function authorized(request: IncomingMessage, credential: Buffer) {
  const header = Buffer.from(request.headers.authorization ?? '');
  return header.length === credential.length && timingSafeEqual(header, credential);
}

function emptyResponse(response: ServerResponse, status: number) {
  response.writeHead(status).end();
}

async function decide(request: IncomingMessage, response: ServerResponse, turn: NativeDeleteTurn): Promise<void> {
  const signal = new AbortController();
  response.once('close', () => signal.abort());
  try {
    const call = await readDeleteRequest(request);
    if (!call) {
      emptyResponse(response, 400);
      return;
    }
    const reason = await turn.decide(call.id, call.operation, signal.signal);
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ approved: reason === undefined, reason }));
  } catch (error) {
    if (!response.destroyed) emptyResponse(response, error instanceof SyntaxError ? 400 : 500);
  }
}

/** Each CLI gets a private endpoint. Only its active owner turn can authorize a delete. */
export function createOpenCodeDeleteHook() {
  const token = randomBytes(32).toString('hex');
  const credential = Buffer.from(`Bearer ${token}`);
  const stopped = new AbortController();
  let active: NativeDeleteTurn | undefined;
  let ready = false;
  let staging: ReturnType<typeof stageDeletePlugin> | undefined;
  const server = createServer((request, response): void => {
    if (request.method !== 'POST' || !authorized(request, credential)) return emptyResponse(response, 403);
    if (request.url === '/ready') {
      ready = true;
      return emptyResponse(response, 204);
    }
    if (request.url !== '/delete' || !active) return emptyResponse(response, 409);
    void decide(request, response, active);
  });
  return {
    /** `holdUntilReady` denies the native tools until the plugin has loaded; see `held-tools.ts`. */
    async prepare(env: NodeJS.ProcessEnv, { holdUntilReady }: { holdUntilReady?: { cwd: string | undefined } } = {}) {
      stopped.signal.throwIfAborted();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening', { signal: stopped.signal });
      stopped.signal.throwIfAborted();
      const { port } = server.address() as AddressInfo;
      staging = stageDeletePlugin(`http://127.0.0.1:${port}`, token);
      const { url } = await staging;
      stopped.signal.throwIfAborted();
      return configuredEnvironment(holdUntilReady ? await holdNativeTools({ env, cwd: holdUntilReady.cwd }) : env, url);
    },
    begin({ input, staged }: Pick<LiveBinding, 'input' | 'staged'>) {
      active?.end();
      active = deleteTurn(input, staged);
    },
    isReady: () => ready,
    end() {
      active?.end();
      active = undefined;
    },
    async close() {
      stopped.abort();
      active?.end();
      active = undefined;
      const closed = new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      // Wait for staging even if the owner stopped mid-launch. The listener closes independently.
      await Promise.allSettled([closed, staging?.then(({ directory }) => rm(directory, { recursive: true, force: true }))]);
    },
  };
}
