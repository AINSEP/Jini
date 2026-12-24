import { nodeAtomicWriter, nodeFileLock } from './node-os-ports.js';
import { fakeRuntimePorts } from '../../ports/__tests__/fakes/runtime.js';
import { fixtureLaunchModel, fixtureModelDiscovery } from './model-discovery-fixture.js';
import { constants, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createAgentExecutor } from '../launch.js';
import { resolveMcpBridgeForRun } from '../mcp-bridge.js';
import { agentRuntimeFixture, boundMcpBridge, runtimeFixture } from './runtime-fixture.js';

const home = vi.hoisted(() => ({ path: '' }));
vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(), homedir: () => home.path,
}));

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(path => fs.rm(path, { recursive: true, force: true }))); });
async function fixture(raw?: string) {
  const root = await fs.mkdtemp(join(tmpdir(), 'agy-permissions-'));
  roots.push(root);
  home.path = root;
  const settingsPath = join(root, '.gemini', 'antigravity-cli', 'settings.json');
  await fs.mkdir(join(root, '.gemini', 'antigravity-cli'), { recursive: true });
  if (raw !== undefined) await fs.writeFile(settingsPath, raw);
  return settingsPath;
}

const antigravityDef = { id: 'antigravity', externalMcpInjection: 'env-passthrough' } as RuntimeAgentDef;

/** Exercise the existing launch seam so the old resolver reaches the regression assertions.
 * The slot is the one the production binding supplies, so the real permission preparation runs end to end. */
function prepare({ mcpServerName }: { mcpServerName?: string } = {}) {
  return resolveMcpBridgeForRun({
    input: { nativeCapabilities: { userMcp: true }, runId: 'run', cwd: '/isolated', def: antigravityDef },
    deps: {
      mechanism: 'env-passthrough', mcpJsonInjection: { command: 'jini-mcp', daemonUrl: 'http://localhost:4317' }, fileLock: nodeFileLock, writer: nodeAtomicWriter, ...boundMcpBridge(antigravityDef),
      ...(mcpServerName === undefined ? {} : { mcpServerName }),
      cleanupStagedFiles: async () => {},
      failBeforeSpawn: async ({ message }) => { throw new Error(message); },
    },
  });
}

it('adds only Jini permission, preserves every other setting and keeps a one-time original backup', async () => {
  const before = { theme: 'dark', permissions: { allow: ['command(git)', 'read_url(example.com)'], ask: ['mcp(other/*)'], deny: ['command(rm)'] }, model: 'existing' };
  const raw = JSON.stringify(before);
  const settingsPath = await fixture(raw);
  await prepare();
  const once = await fs.readFile(settingsPath, 'utf8');
  expect(JSON.parse(once)).toEqual({ ...before, permissions: { ...before.permissions, allow: [...before.permissions.allow, 'mcp(jini/*)'] } });
  expect(await fs.readFile(`${settingsPath}.jini-backup`, 'utf8')).toBe(raw);
  expect(JSON.parse(once).permissions.allow).not.toContain('mcp(*)');
  expect(JSON.parse(once).permissions.allow).not.toContain('mcp(other/*)');
  await prepare();
  expect(await fs.readFile(settingsPath, 'utf8')).toBe(once);
  // Later edits still cannot replace the first backup.
  await fs.writeFile(settingsPath, JSON.stringify({ ...before, theme: 'light' }));
  await prepare();
  expect(await fs.readFile(`${settingsPath}.jini-backup`, 'utf8')).toBe(raw);
});

it('keeps exactly one Jini grant without removing or reordering any other rules', async () => {
  const settingsPath = await fixture(JSON.stringify({ permissions: { allow: ['command(git)', 'mcp(jini/*)', 'read_file(src/)', 'mcp(jini/*)', 'command(git)'] } }));
  await prepare();
  expect(JSON.parse(await fs.readFile(settingsPath, 'utf8')).permissions.allow).toEqual(['command(git)', 'mcp(jini/*)', 'read_file(src/)', 'command(git)']);
});

it('serializes concurrent setup and creates a missing settings file with only the Jini rule', async () => {
  const settingsPath = await fixture();
  await Promise.all(Array.from({ length: 3 }, () => prepare()));
  expect(JSON.parse(await fs.readFile(settingsPath, 'utf8'))).toEqual({ permissions: { allow: ['mcp(jini/*)'] } });
  await expect(fs.access(`${settingsPath}.jini-backup`, constants.F_OK)).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['{broken', '[]', '{"permissions":[]}', '{"permissions":null}', '{"permissions":{"allow":"mcp(*)"}}'])('refuses malformed settings without replacing them: %s', async raw => {
  const settingsPath = await fixture(raw);
  let message = raw === '[]' ? 'Antigravity settings must be an object' : 'Antigravity permissions.allow must be an array';
  if (raw === '{broken') {
    try { JSON.parse(raw); } catch (error) {
      if (error instanceof SyntaxError) message = error.message;
      else throw error;
    }
  }
  await expect(prepare()).rejects.toThrow(message);
  expect(await fs.readFile(settingsPath, 'utf8')).toBe(raw);
});

it('launch preparation authorizes the Jini bridge before returning delivery, and fails closed on setup errors', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const authorize = vi.fn(async (_required: { serverName: string; delivery: unknown }) => { await gate; });
  const cleanupStagedFiles = vi.fn(async () => {});
  const failBeforeSpawn = vi.fn(async (input: { message: string }): Promise<never> => { throw new Error(input.message); });
  const input = { nativeCapabilities: { userMcp: true }, runId: 'run', cwd: '/isolated', def: { id: 'antigravity', externalMcpInjection: 'env-passthrough' } as RuntimeAgentDef };
  const deps = { mechanism: 'env-passthrough' as const, mcpJsonInjection: { command: 'jini-mcp', daemonUrl: 'http://localhost:4317' }, cleanupStagedFiles, failBeforeSpawn, ...fakeRuntimePorts(), mcpBridge: { prepare: authorize } };
  let ready = false;
  const pending = resolveMcpBridgeForRun({ input, deps }).then(value => { ready = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'jini', delivery: expect.objectContaining({ kind: 'env-passthrough' }) }));
  expect(ready).toBe(false);
  release();
  expect(await pending).toMatchObject({ kind: 'env-passthrough' });
  authorize.mockRejectedValueOnce(new Error('settings not writable'));
  await expect(resolveMcpBridgeForRun({ input, deps })).rejects.toThrow('settings not writable');
  expect(cleanupStagedFiles).toHaveBeenCalledOnce();
  expect(failBeforeSpawn).toHaveBeenCalledOnce();
  authorize.mockClear();
  await resolveMcpBridgeForRun({ input, deps: { ...deps, mcpJsonInjection: undefined } });
  // With no injection configured the slot sees no delivery (the binding's own early return is pinned in agent-runtime).
  expect(authorize.mock.calls.map(([required]) => required.delivery)).toEqual([null]);
  authorize.mockClear();
  const { mcpBridge: _unbound, ...unbound } = deps;
  await resolveMcpBridgeForRun({ input: { ...input, def: { ...input.def, id: 'another-agent' } }, deps: unbound });
  expect(authorize).not.toHaveBeenCalled();
});

it('mints no credential and writes no personal permission without explicit consent', async () => {
  const credential = vi.fn(() => 'sentinel');
  const authorize = vi.fn(async () => {});
  const ports = fakeRuntimePorts();
  const input = { runId: 'unapproved', cwd: '/site', def: { id: 'antigravity', externalMcpInjection: 'env-passthrough' } as RuntimeAgentDef };
  const deps = { mechanism: 'env-passthrough' as const, mcpJsonInjection: { command: 'bridge', daemonUrl: 'http://localhost', credential },
    cleanupStagedFiles: async () => {}, ...ports, mcpBridge: { prepare: authorize },
    failBeforeSpawn: async ({ message }: { message: string }): Promise<never> => { throw new Error(message); } };
  await expect(resolveMcpBridgeForRun({ input, deps })).rejects.toThrow(/approval/);
  expect(credential).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
  // A refused start acquires nothing: no lock taken, nothing written, backed up or released.
  expect(ports.log).toEqual([]);
});

it('grants the host-named tool server and leaves a grant under the old name in place', async () => {
  const settingsPath = await fixture(JSON.stringify({ permissions: { allow: ['mcp(jini/*)'] } }));
  await prepare({ mcpServerName: 'acme-tools' });
  await prepare({ mcpServerName: 'acme-tools' });
  expect(JSON.parse(await fs.readFile(settingsPath, 'utf8')).permissions.allow).toEqual(['mcp(jini/*)', 'mcp(acme-tools/*)']);
});

const sessionDef = { id: 'antigravity', name: 'Antigravity', externalMcpInjection: 'acp-merge', mcpPersonalSettings: true } as RuntimeAgentDef;

/** The delivery the real definition declares: the server travels with the ACP session. */
function prepareSession({ userMcp, mcpServerName, credential = () => 'run-key' }: { userMcp: boolean | undefined; mcpServerName?: string | undefined; credential?: () => string }) {
  return resolveMcpBridgeForRun({
    input: { nativeCapabilities: userMcp === undefined ? {} : { userMcp }, runId: 'run', cwd: '/isolated', def: sessionDef },
    deps: {
      mechanism: 'acp-merge', mcpJsonInjection: { command: 'jini-mcp', daemonUrl: 'http://localhost:4317', credential }, fileLock: nodeFileLock, writer: nodeAtomicWriter, ...boundMcpBridge(sessionDef),
      ...(mcpServerName === undefined ? {} : { mcpServerName }),
      cleanupStagedFiles: async () => {},
      failBeforeSpawn: async ({ message }) => { throw new Error(message); },
    },
  });
}

it.each([[undefined, 'jini'], ['acme-tools', 'acme-tools']])('with host name %s, writes the grant for the server the ACP session carries, named %s', async (mcpServerName, name) => {
  const settingsPath = await fixture();
  const delivery = await prepareSession({ userMcp: true, mcpServerName });
  expect(delivery).toMatchObject({ kind: 'acp-merge', mcpServers: [{ name, env: { JINI_RUN_ID: 'run', JINI_DAEMON_TOKEN: 'run-key' } }] });
  expect(JSON.parse(await fs.readFile(settingsPath, 'utf8'))).toEqual({ permissions: { allow: [`mcp(${name}/*)`] } });
});

it.each([false, undefined])('with personal MCP %s, refuses a session delivery before any credential or write', async (userMcp) => {
  const settingsPath = await fixture();
  const credential = vi.fn(() => 'run-key');
  await expect(prepareSession({ userMcp, credential })).rejects.toThrow("Antigravity needs your approval before changing its personal settings to allow this app's tools.");
  expect(credential).not.toHaveBeenCalled();
  await expect(fs.access(settingsPath, constants.F_OK)).rejects.toMatchObject({ code: 'ENOENT' });
});

const launchableDef: RuntimeAgentDef = {
  ...fixtureModelDiscovery, id: 'antigravity', name: 'Antigravity', bin: 'agy', versionArgs: ['--version'], fallbackModels: [],
  buildArgs: () => ['-p', '-'], streamFormat: 'plain', promptViaStdin: true, externalMcpInjection: 'env-passthrough',
};

function hostExecutor({ spawn, mcpServerName }: { spawn: () => never; mcpServerName?: string }) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const agentRuntime = agentRuntimeFixture({
    getAgentDef: ({ id }) => (id === launchableDef.id ? launchableDef : null),
    resolveModelForLaunch: fixtureLaunchModel,
    resolveAgentLaunch: () => ({ selectedPath: '/fake/agy', pathResolvedPath: '/fake/agy', configuredOverridePath: null, launchPath: '/fake/agy', launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
    applyAgentLaunchEnv: ({ env }) => env,
  });
  const runtime = { ...runtimeFixture({ spawn }), fileLock: nodeFileLock, writer: nodeAtomicWriter };
  const executor = createAgentExecutor({ lifecycle, runtime, agentRuntime, hostEnv: {} }, {
    mcpJsonInjection: { command: 'jini-mcp', daemonUrl: 'http://localhost:4317' },
    ...(mcpServerName === undefined ? {} : { mcpServerName }),
  });
  return { lifecycle, executor };
}

it.each([[undefined, 'jini'], ['acme-tools', 'acme-tools']])('createAgentExecutor carries the tool-server name %s to the grant a real launch writes', async (mcpServerName, granted) => {
  const settingsPath = await fixture();
  // The grant is written before the spawn, so a spawn that refuses is as far as this launch needs to go.
  const spawn = vi.fn((): never => { throw new Error('agy is not installed here'); });
  const { lifecycle, executor } = hostExecutor({ spawn, ...(mcpServerName === undefined ? {} : { mcpServerName }) });
  const { run } = await lifecycle.start({ contextRef: 'ctx' });
  await expect(executor.run({ runId: run.id, agentId: 'antigravity', prompt: 'x', cwd: home.path }, { nativeCapabilities: { userMcp: true } })).rejects.toThrow();
  expect(spawn).toHaveBeenCalledOnce();
  expect(JSON.parse(await fs.readFile(settingsPath, 'utf8')).permissions.allow).toEqual([`mcp(${granted}/*)`]);
});

it.each(['', 'two__parts', 'has space', 'a/b', 'dotted.name', 'mcp(*)', 'x'.repeat(33)])('refuses the tool-server name %j when the executor is created, saying what is allowed', mcpServerName => {
  expect(() => hostExecutor({ spawn: () => { throw new Error('unused'); }, mcpServerName }))
    .toThrow(`Invalid MCP server name ${JSON.stringify(mcpServerName)}: use 1 to 32 letters, digits, "-" or "_", with no "__".`);
});
