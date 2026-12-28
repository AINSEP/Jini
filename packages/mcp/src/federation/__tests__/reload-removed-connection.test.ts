import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { connectMcpHttpSession } from '../adapter.http.js';
import { attachFederatedMcpTools } from '../bootstrap.js';
import { FEDERATED_CONNECTION_DEFAULTS, type ResolvedFederatedConnection } from '../config.js';
import type { McpSessionPort } from '../ports.js';
import { createFederationReloadCoordinator } from '../reload.js';
import { refreshFrozenFederationGrants } from '../frozen-grants.js';
import { connectMcpStdioSession, spawnMcpStdioChannel } from '../stdio/adapter.stdio.js';
import { InMemoryMcpSession, ScriptedMcpStdioChannel } from '../testing/adapter.memory.js';
import { messages } from './fixtures.js';

const TOOL = { name: 'read', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } };
const clientInfo = { name: 'fixture-client', version: '1' };
const connection: ResolvedFederatedConnection = {
  config: { ...FEDERATED_CONNECTION_DEFAULTS, connectionId: 'media', label: 'Media', allowedToolNames: ['read'],
    writeAllowedToolNames: [], origin: { kind: 'roster', admissionRevision: 'revision-1' } },
  launch: { url: 'https://media.example.test/mcp', headers: {} },
};

async function attachRoster(connect: () => Promise<McpSessionPort>) {
  const registry = createToolRegistry({});
  const roster = { connections: [connection] };
  const deps = { errorCode: 'MCP', messages, permissionGate: async () => {} };
  // The executor replaces a raw handler error with an incident message, so keep the session's own.
  const callErrors: string[] = [];
  const observedConnect = async () => {
    const session = await connect();
    const callTool = session.callTool.bind(session);
    session.callTool = (required, options) => callTool(required, options).catch((error: Error) => {
      callErrors.push(error.message);
      throw error;
    });
    return session;
  };
  await attachFederatedMcpTools({ registry, deps, connect: observedConnect }, { connections: [], extraConnections: [connection] });
  const coordinator = createFederationReloadCoordinator({ initiallyAdmitted: ['media'],
    coordDeps: { registry, deps, connect: observedConnect, resolveConnections: async () => roster.connections } });
  const call = () => createToolExecutor({ registry }).execute({ toolId: 'mcp__media__read', principal: { id: 'member' }, run: { id: 'run' }, input: {} });
  return { registry, roster, coordinator, call, callErrors };
}

it('closes a removed or disabled connection once, and connects again when it returns', async () => {
  const sessions: InMemoryMcpSession[] = [];
  const closes: number[] = [];
  const { registry, roster, coordinator } = await attachRoster(async () => {
    const session = new InMemoryMcpSession({ tools: [TOOL] });
    const index = sessions.push(session) - 1;
    const close = session.close.bind(session);
    closes.push(0);
    session.close = async (required) => { closes[index] = (closes[index] ?? 0) + 1; await close(required); };
    return session;
  });

  // Disabling and removing look the same here: the roster no longer resolves the connection.
  roster.connections = [];
  expect(await coordinator.reload({})).toHaveProperty('removedConnectionIds', ['media']);
  await coordinator.reload({});
  expect(closes).toEqual([1]);
  expect(coordinator.admittedConnectionIds().has('media')).toBe(false);

  roster.connections = [connection];
  expect((await coordinator.reload({})).newlyAdmittedConnectionIds).toEqual(['media']);
  expect(sessions).toHaveLength(2);
  expect(registry.list({}).map(tool => tool.id)).toEqual(['mcp__media__read']);
});

it('keeps reloading when closing a removed connection fails', async () => {
  const session = new InMemoryMcpSession({ tools: [TOOL] });
  session.close = async () => { throw new Error('close failed'); };
  const { registry, roster, coordinator } = await attachRoster(async () => session);
  roster.connections = [];
  expect(await coordinator.reload({})).toHaveProperty('removedConnectionIds', ['media']);
  expect(registry.list({})).toEqual([]);
});

it('rejects a call still pending on a removed stdio server', async () => {
  let pending = false;
  const channel = new ScriptedMcpStdioChannel({ messages, respond: ({ message }) => {
    if (message.method === 'tools/call') pending = true;
    if (message.id === undefined || message.method === 'tools/call') return undefined;
    const result = message.method === 'initialize'
      ? { protocolVersion: '2025-06-18', serverInfo: { name: 'fixture', version: '1' } }
      : { tools: [TOOL] };
    return { jsonrpc: '2.0', id: message.id, result };
  } });
  const { roster, coordinator, call, callErrors } = await attachRoster(() => connectMcpStdioSession({ channel, requestTimeoutMs: 60_000, clientInfo, messages }));
  const running = call();
  await vi.waitFor(() => expect(pending).toBe(true));
  roster.connections = [];
  await coordinator.reload({});
  const result = await running;
  expect(result.status).toBe('failed');
  expect(callErrors).toEqual([expect.stringContaining('session closed before the request completed')]);
});

it('rejects a call still pending on a removed HTTP server', async () => {
  let pending = false;
  const exchange = { send: async (request: { method: string }, { body, signal }: { body?: string | undefined; signal?: AbortSignal | undefined } = {}) => {
    const frame = JSON.parse(body ?? '{}') as { id?: number; method?: string };
    if (frame.method === 'tools/call') {
      pending = true;
      await new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    }
    const result = frame.method === 'initialize'
      ? { protocolVersion: '2025-06-18', serverInfo: { name: 'fixture', version: '1' } }
      : { tools: [TOOL] };
    return { status: 200, contentType: 'application/json', sessionId: undefined, wwwAuthenticate: undefined,
      text: frame.id === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }) };
  } };
  const { roster, coordinator, call, callErrors } = await attachRoster(() => connectMcpHttpSession({ exchange, messages, clientInfo,
    spec: { url: 'https://media.example.test/mcp', headers: {} }, requestTimeoutMs: 60_000, bearerToken: () => undefined }));
  const running = call();
  await vi.waitFor(() => expect(pending).toBe(true));
  roster.connections = [];
  await coordinator.reload({});
  const result = await running;
  expect(result.status).toBe('failed');
  expect(callErrors).toEqual(['mcp-federation: session is closed']);
});

// A real child that keeps running after its stdin ends, as a poorly behaved server does.
const STUBBORN_SERVER = `
require("node:fs").writeFileSync(require("node:path").join(__dirname, "pid"), String(process.pid));
setInterval(() => {}, 1000);
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const result = message.method === "initialize"
    ? { protocolVersion: "2025-06-18", serverInfo: { name: "fixture", version: "1" } }
    : { tools: [${JSON.stringify(TOOL)}] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
});
`;

let childRoot: string | undefined;
let childPid: number | undefined;

function isRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

afterEach(async () => {
  if (childPid !== undefined && isRunning(childPid)) process.kill(childPid, 'SIGKILL');
  if (childRoot !== undefined) await rm(childRoot, { recursive: true, force: true });
  childPid = undefined;
  childRoot = undefined;
});

it('ends the process of a removed stdio server that ignores stdin end', async () => {
  childRoot = await mkdtemp(path.join(os.tmpdir(), 'mcp-removed-'));
  const script = path.join(childRoot, 'server.cjs');
  await writeFile(script, STUBBORN_SERVER);
  const { roster, coordinator } = await attachRoster(() => connectMcpStdioSession({
    channel: spawnMcpStdioChannel({ command: process.execPath, args: [script], env: {}, launchEnv: {}, messages }),
    requestTimeoutMs: 10_000, clientInfo, messages,
  }));
  const pid = Number(await readFile(path.join(childRoot, 'pid'), 'utf8'));
  childPid = pid;
  expect(isRunning(pid)).toBe(true);
  roster.connections = [];
  await coordinator.reload({});
  await vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 5_000 });
});

it('keeps the close error of a dropped connection', async () => {
  const session = new InMemoryMcpSession({ tools: [TOOL] });
  const error = new Error('close failed');
  session.close = async () => { throw error; };
  const { registry, roster } = await attachRoster(async () => session);
  roster.connections = [];
  const result = await refreshFrozenFederationGrants({ registry, connections: [] });
  expect(result.closeFailures).toEqual([{ connectionId: 'media', error }]);
});
