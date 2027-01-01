import { access, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { requestLoopbackHttp } from '@jini-ai/platform/net';
import type { DeleteApprovalDecision, DeleteApprovalPort, LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createOpenCodeDeleteHook } from '../opencode/delete-hook.js';
import nativeDeletePlugin, * as nativeDeletePluginModule from '../opencode/delete-plugin.js';
import { mergeEnvContentMcpConfig, withOpenCodeHttpMcp } from '../opencode/mcp-config.js';
import { OPENCODE_CONFIG_ENV } from '../opencode/constants.js';

const hookTimeout = 20_000;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function launch(requestApproval: DeleteApprovalPort['requestApproval'], bridge?: 'stdio' | 'http') {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-delete-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const builtModule = new URL('../../../dist/defs/opencode/delete-hook.js', import.meta.url).href;
  const shipped = await import(/* @vite-ignore */ builtModule) as { createOpenCodeDeleteHook: typeof createOpenCodeDeleteHook };
  const hook = shipped.createOpenCodeDeleteHook();
  cleanup.push(() => hook.close());
  const permission = { bash: { 'git status': 'allow', '*': 'deny' }, edit: 'allow' };
  const existingRaw = JSON.stringify({ permission, plugin: ['existing-plugin'] });
  const initial = { [OPENCODE_CONFIG_ENV]: existingRaw };
  if (bridge === 'stdio') initial[OPENCODE_CONFIG_ENV] = mergeEnvContentMcpConfig({
    existingRaw, serverName: 'jini', entry: { command: 'fixture', args: [], env: {} },
  });
  const env = await hook.prepare(bridge === 'http' ? withOpenCodeHttpMcp({
    env: initial, envVar: OPENCODE_CONFIG_ENV, serverName: 'jini', endpoint: { url: 'https://fixture.invalid', token: 'fixture' },
  }) : initial);
  const binding: LiveBinding = {
    input: { runId: 'owner-turn', cwd: directory }, launch: { config: '', servers: {}, invocation: { args: [] } },
    staged: { closeToolConnection: undefined, nativeDeleteApproval: { requestApproval } },
  };
  hook.begin(binding);
  expect(hook.isReady()).toBe(false);
  // Load the exact entry OpenCode receives, using the shipped plugin module and launch config.
  const entry = new URL(JSON.parse(env[OPENCODE_CONFIG_ENV]!).plugin[1] as string);
  const staged = createRequire(import.meta.url)(fileURLToPath(entry)) as { default: (input: { directory: string }) => ReturnType<typeof nativeDeletePlugin> };
  // Node adds the interop marker when requiring an ES module with a default export.
  expect(Object.keys(staged)).toEqual(['__esModule', 'default']);
  const plugin = await staged.default({ directory });
  expect(hook.isReady()).toBe(true);
  return { directory, entry, env, hook, permission, before: (tool: string, args: Record<string, unknown>) =>
    plugin['tool.execute.before']({ tool, callID: 'native-call' }, { args }) };
}

it('exports the single function OpenCode expects from a local plugin', () => {
  expect(Object.keys(nativeDeletePluginModule)).toEqual(['default']);
});

it('keeps existing permissions and never phones home for ordinary commands or patches', async () => {
  const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>();
  const { before, entry, env, hook, permission } = await launch(requestApproval);
  expect(JSON.parse(env[OPENCODE_CONFIG_ENV]!)).toEqual({ permission,
    plugin: ['existing-plugin', expect.stringMatching(/\/delete-plugin\.mjs$/)] });
  expect(Object.keys(env)).toEqual([OPENCODE_CONFIG_ENV]);
  if (process.platform !== 'win32') expect((await stat(entry)).mode & 0o777).toBe(0o600);
  await hook.close();
  await expect(access(entry)).rejects.toMatchObject({ code: 'ENOENT' });
  // A closed endpoint would reject any request. Ordinary work needs no connection to Jini.
  await before('bash', { command: 'ls' });
  await before('bash', { command: 'echo rm example.txt' });
  await before('apply_patch', { patchText: '*** Begin Patch\n*** Add File: sample.txt\n+data\n*** End Patch' });
  expect(requestApproval).not.toHaveBeenCalled();
}, hookTimeout);

it.each([false, true])('holds shell deletes until the existing card answers, with explicit workdir %s', async explicit => {
  let confirm!: (decision: DeleteApprovalDecision) => void;
  const decision = new Promise<DeleteApprovalDecision>(resolve => { confirm = resolve; });
  const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>().mockReturnValue(decision);
  const { directory, before } = await launch(requestApproval);
  const workdir = explicit ? join(directory, 'nested') : directory;
  if (explicit) await mkdir(workdir);
  const target = join(workdir, 'target.txt');
  await writeFile(target, 'fixture');
  const execution = vi.fn();
  const blocked = before('bash', { command: 'rm target.txt', ...(explicit ? { workdir: 'nested' } : {}) }).then(execution);
  await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledOnce());
  expect(requestApproval.mock.calls[0]?.[0]).toMatchObject({ mode: 'targets', targets: [{ realPath: target }] });
  expect(execution).not.toHaveBeenCalled();
  confirm({ approved: true });
  await blocked;
  expect(execution).toHaveBeenCalledOnce();
}, hookTimeout);

it.each([['', '\n'], ['\t', '\r\n'], ['  ', '\n']])(
  'holds only delete entries from a mixed patch when the header uses %j and lines use %j', async (spacing, newline) => {
    const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>().mockResolvedValue({ approved: false, reason: 'Fixture refusal' });
    const { directory, before } = await launch(requestApproval);
    const target = join(directory, 'old.txt');
    await writeFile(target, 'fixture');
    const patch = ['*** Begin Patch', '*** Add File: new.txt', '+*** Delete File: ignored.txt',
      `*** Delete File:${spacing}old.txt`, '*** End Patch'].join(newline);
    await expect(before('apply_patch', { patchText: patch })).rejects.toThrow('Fixture refusal');
    expect(requestApproval.mock.calls).toEqual([[expect.objectContaining({ mode: 'targets', targets: [expect.objectContaining({ realPath: target })] }),
      expect.objectContaining({ turnId: 'owner-turn' })]]);
  }, hookTimeout);

it('rejects other callers and deletes after the owner turn ends', async () => {
  const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>();
  const { before, entry, hook } = await launch(requestApproval);
  const endpoint = (await readFile(entry, 'utf8')).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  const reply = await requestLoopbackHttp({ url: new URL('/ready', endpoint).href, method: 'POST' });
  expect(reply.status).toBe(403);
  hook.end();
  await expect(before('bash', { command: 'rm target.txt' })).rejects.toThrow('Delete approval unavailable');
  expect(requestApproval).not.toHaveBeenCalled();
}, hookTimeout);

it('releases the setup wait if the process is stopped before its hook starts listening', async () => {
  const hook = createOpenCodeDeleteHook();
  const refused = expect(hook.prepare({})).rejects.toThrow('The operation was aborted');
  await hook.close();
  await refused;
}, hookTimeout);

it('will not send a delete approval credential outside the loopback interface', async () => {
  await expect(nativeDeletePlugin({ directory: 'fixture' }, { endpoint: 'http://localhost.example', credential: 'fixture-credential' }))
    .rejects.toThrow('Delete approval unavailable');
});

it('holds the native tools until the loaded plugin releases them from the configuration', async () => {
  const builtModule = new URL('../../../dist/defs/opencode/delete-hook.js', import.meta.url).href;
  const shipped = await import(/* @vite-ignore */ builtModule) as { createOpenCodeDeleteHook: typeof createOpenCodeDeleteHook };
  const hook = shipped.createOpenCodeDeleteHook();
  cleanup.push(() => hook.close());
  const directory = await mkdtemp(join(tmpdir(), 'opencode-held-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const permission = { bash: 'allow', edit: 'ask' };
  const env = await hook.prepare({ HOME: directory, [OPENCODE_CONFIG_ENV]: JSON.stringify({ permission }) },
    { holdUntilReady: { cwd: directory } });
  const config = JSON.parse(env[OPENCODE_CONFIG_ENV]!);
  expect(config.permission).toMatchObject({ 'b**a**s**h': 'deny', 'e**d**i**t': 'deny' });
  const staged = createRequire(import.meta.url)(fileURLToPath(new URL(config.plugin[0]))) as { default: (input: { directory: string }) => ReturnType<typeof nativeDeletePlugin> };
  const plugin = await staged.default({ directory });
  await plugin.config(config);
  expect(config.permission).toEqual(permission);
  expect(config.agent.build.permission).toEqual({});
}, hookTimeout);

it.each(['stdio', 'http'] as const)('honors a refused native shell delete with the %s bridge attached', async bridge => {
  const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>().mockResolvedValue({ approved: false, reason: 'Fixture refusal' });
  const { directory, env, before } = await launch(requestApproval, bridge);
  expect(JSON.parse(env[OPENCODE_CONFIG_ENV]!).mcp.jini.type).toBe(bridge === 'stdio' ? 'local' : 'remote');
  const target = join(directory, 'target.txt');
  await writeFile(target, 'fixture');
  await expect(before('bash', { command: 'rm target.txt' })).rejects.toThrow('Fixture refusal');
  expect(requestApproval.mock.calls).toEqual([[expect.objectContaining({ mode: 'targets', targets: [expect.objectContaining({ realPath: target })] }),
    expect.objectContaining({ turnId: 'owner-turn' })]]);
}, hookTimeout);
