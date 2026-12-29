import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { requestLoopbackHttp } from '@jini-ai/platform/net';
import type { DeleteApprovalDecision, DeleteApprovalPort, LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createOpenCodeDeleteHook } from '../opencode/delete-hook.js';
import nativeDeletePlugin, * as nativeDeletePluginModule from '../opencode/delete-plugin.js';
import { OPENCODE_CONFIG_ENV, OPENCODE_DELETE_CREDENTIAL, OPENCODE_DELETE_ENDPOINT } from '../opencode/constants.js';

const hookTimeout = 20_000;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function launch(requestApproval: DeleteApprovalPort['requestApproval']) {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-delete-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const hook = createOpenCodeDeleteHook();
  cleanup.push(() => hook.close());
  const permission = { bash: { 'git status': 'allow', '*': 'deny' }, edit: 'allow' };
  const env = await hook.prepare({ [OPENCODE_CONFIG_ENV]: JSON.stringify({ permission, plugin: ['existing-plugin'] }) });
  const binding: LiveBinding = {
    input: { runId: 'owner-turn', cwd: directory }, launch: { config: '', servers: {}, invocation: { args: [] } },
    staged: { closeToolConnection: undefined, nativeDeleteApproval: { requestApproval } },
  };
  hook.begin(binding);
  expect(hook.isReady()).toBe(false);
  vi.stubEnv(OPENCODE_DELETE_ENDPOINT, env[OPENCODE_DELETE_ENDPOINT]);
  vi.stubEnv(OPENCODE_DELETE_CREDENTIAL, env[OPENCODE_DELETE_CREDENTIAL]);
  const plugin = await nativeDeletePlugin({ directory });
  expect(hook.isReady()).toBe(true);
  return { directory, env, hook, permission, before: (tool: string, args: Record<string, unknown>) =>
    plugin['tool.execute.before']({ tool, callID: 'native-call' }, { args }) };
}

it('exports the single function OpenCode expects from a local plugin', () => {
  expect(Object.keys(nativeDeletePluginModule)).toEqual(['default']);
});

it('keeps existing permissions and never phones home for ordinary commands or patches', async () => {
  const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>();
  const { before, env, hook, permission } = await launch(requestApproval);
  expect(JSON.parse(env[OPENCODE_CONFIG_ENV]!)).toEqual({ permission,
    plugin: ['existing-plugin', expect.stringMatching(/\/delete-plugin\.js$/)] });
  await hook.close();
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
  const { before, env, hook } = await launch(requestApproval);
  const reply = await requestLoopbackHttp({ url: new URL('/ready', env[OPENCODE_DELETE_ENDPOINT]).href, method: 'POST' });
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
  vi.stubEnv(OPENCODE_DELETE_ENDPOINT, 'http://localhost.example');
  vi.stubEnv(OPENCODE_DELETE_CREDENTIAL, 'fixture-credential');
  await expect(nativeDeletePlugin({ directory: 'fixture' })).rejects.toThrow('Delete approval unavailable');
});
