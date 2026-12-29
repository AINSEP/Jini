import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import type { LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import { deleteTurn, type NativeDeleteTurn } from '../../native-delete-turn.js';
import { parseSettingsJson } from '../../model-discovery-config-types.js';
import type { NativeOperation } from '../../native-delete-policy.js';
import { OPENCODE_CONFIG_ENV } from './constants.js';

/** Where one CLI reads inline configuration, and how it expects a plugin file to export itself. */
type PluginHost = { name: string; configEnv: string; entry: 'function' | 'module' };

const OPENCODE_HOST: PluginHost = { name: 'OpenCode', configEnv: OPENCODE_CONFIG_ENV, entry: 'function' };
// Kilo and MiMo Code are OpenCode forks with their own variable names and a `{ id, server }` plugin module.
const KILO_HOST: PluginHost = { name: 'Kilo', configEnv: 'KILO_CONFIG_CONTENT', entry: 'module' };
const MIMO_HOST: PluginHost = { name: 'MiMo Code', configEnv: 'MIMOCODE_CONFIG_CONTENT', entry: 'module' };

/** Adds the plugin after the person's own, so nothing they configured is replaced. */
function configuredEnvironment(env: NodeJS.ProcessEnv, plugin: string, host: PluginHost): NodeJS.ProcessEnv {
  const raw = env[host.configEnv];
  const config = raw ? parseSettingsJson({ raw }) : {};
  if (!config || (config.plugin !== undefined && !Array.isArray(config.plugin))) throw new Error(`The ${host.name} configuration cannot load the delete approval hook`);
  return { ...env, [host.configEnv]: JSON.stringify({ ...config, plugin: [...(config.plugin ?? []), plugin] }) };
}

function pluginEntry(plugin: string, settings: string, host: PluginHost) {
  const load = `context => plugin(context, ${settings})`;
  const exported = host.entry === 'module' ? `{ id: 'jini-delete-approval', server: ${load} }` : load;
  return `import plugin from ${JSON.stringify(plugin)};\nexport default ${exported};\n`;
}

/** The CLI gets an ordinary local plugin URL. Its private credential stays out of the displayed config. */
async function stageDeletePlugin(endpoint: string, credential: string, host: PluginHost) {
  const directory = await mkdtemp(join(tmpdir(), 'jini-delete-hook-'));
  const entry = join(directory, 'delete-plugin.mjs');
  try {
    const plugin = new URL('./delete-plugin.js', import.meta.url).href;
    const settings = JSON.stringify({ endpoint, credential });
    await writeFile(entry, pluginEntry(plugin, settings, host), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return { directory, url: pathToFileURL(entry).href };
  } catch (error) {
    await Promise.allSettled([rm(directory, { recursive: true, force: true })]);
    throw error;
  }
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
  } catch (error) {
    if (!response.destroyed) emptyResponse(response, error instanceof SyntaxError ? 400 : 500);
  }
}

export function createOpenCodeDeleteHook() {
  return createPluginDeleteHook(OPENCODE_HOST);
}

export function createKiloDeleteHook() {
  return createPluginDeleteHook(KILO_HOST);
}

export function createMimoDeleteHook() {
  return createPluginDeleteHook(MIMO_HOST);
}

/** Each CLI gets a private endpoint. Only its active owner turn can authorize a delete. */
function createPluginDeleteHook(host: PluginHost) {
  const token = randomBytes(32).toString('hex');
  const credential = Buffer.from(`Bearer ${token}`);
  const stopped = new AbortController();
  let active: NativeDeleteTurn | undefined;
  let ready = false;
  let staging: ReturnType<typeof stageDeletePlugin> | undefined;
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
      stopped.signal.throwIfAborted();
      const { port } = server.address() as AddressInfo;
      staging = stageDeletePlugin(`http://127.0.0.1:${port}`, token, host);
      const { url } = await staging;
      stopped.signal.throwIfAborted();
      return configuredEnvironment(env, url, host);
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
